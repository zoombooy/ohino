package ohino.jdbc;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
/**
 * o-hino JDBC 桥
 * ==============
 * 一个常驻的小 JVM，通过标准输入 / 标准输出与主进程按行交换 JSON：
 *
 *   请求：{"id": 1, "op": "open|tables|columns|query|explain|sample|close|ping", ...参数}
 *   响应：{"id": 1, "ok": true, "data": {...}}
 *         {"id": 1, "ok": false, "error": "...", "code": "...", "sqlState": "..."}
 *
 * 设计约束：
 *   - 密码只经标准输入传入，不出现在进程参数里（否则同机器的其他进程能看到）；
 *   - 元数据一律走 JDBC 标准的 DatabaseMetaData，不为每种数据库单独写系统表 SQL；
 *   - 查询限时（setQueryTimeout）限量（setMaxRows + 多读一行判断截断），连接建立后置为只读；
 *   - 只支持 Java 8 语法与 API：预编译一次，在任何 JVM 上都能直接运行；
 *   - 任何异常都转成结构化响应，不让进程因单个请求崩溃；标准输入关闭即退出。
 *
 * SQL 本身的安全校验（只读、表白名单等）在主进程的 sqlGuard 里完成，这里不做解析。
 */
public final class OhinoJdbcBridge {

    private static final String[] TABLE_TYPES = {"TABLE", "VIEW", "MATERIALIZED VIEW", "BASE TABLE"};
    private static final int MAX_ERROR_CHARS = 600;
    private static final int MAX_PLAN_ROWS = 500;
    /** 非 PG 方言回退逐表查键时的上限：超过就只查前 N 张表，避免大库上哑等超时 */
    private static final int MAX_KEY_TABLES = 200;

    /** 带错误码的内部异常：决定响应里的 code 字段 */
    static final class BridgeException extends Exception {
        final String code;
        final String sqlState;

        BridgeException(String code, String message) {
            this(code, message, null);
        }

        BridgeException(String code, String message, String sqlState) {
            super(message);
            this.code = code;
            this.sqlState = sqlState;
        }
    }

    /** 一次打开的连接及其过滤规则 */
    static final class Session {
        final Connection connection;
        final DatabaseMetaData meta;
        final Set<String> includeSchemas = new LinkedHashSet<String>();
        final List<String> includeSchemaPatterns = new ArrayList<String>();
        final Set<String> excludeSchemas = new LinkedHashSet<String>();
        final String identifierQuote;

        Session(Connection connection, List<Object> include, List<Object> exclude) throws SQLException {
            this.connection = connection;
            this.meta = connection.getMetaData();
            if (include != null) {
                for (Object item : include) {
                    addLower(includeSchemas, item);
                    // 元数据查询保留原始大小写：部分数据库对 schema 模式匹配区分大小写
                    String pattern = item == null ? "" : item.toString().trim();
                    if (!pattern.isEmpty()) includeSchemaPatterns.add(pattern);
                }
            }
            if (exclude != null) {
                for (Object item : exclude) addLower(excludeSchemas, item);
            }
            String quote = meta.getIdentifierQuoteString();
            // 空格表示该数据库不支持引用标识符
            this.identifierQuote = quote == null || quote.trim().isEmpty() ? "" : quote;
        }

        private static void addLower(Set<String> target, Object item) {
            if (item != null) {
                String value = item.toString().trim().toLowerCase(Locale.ROOT);
                if (!value.isEmpty()) target.add(value);
            }
        }

        /** 元数据检索模式：白名单逐个精确查，避免在大库上扫描全部 schema */
        List<String> schemaPatterns() {
            return includeSchemaPatterns.isEmpty()
                    ? Collections.singletonList("%")
                    : includeSchemaPatterns;
        }

        /** 配置了白名单就只看白名单；否则排除系统 schema */
        boolean schemaVisible(String schema) {
            String key = schema == null ? "" : schema.toLowerCase(Locale.ROOT);
            if (!includeSchemas.isEmpty()) return includeSchemas.contains(key);
            return !excludeSchemas.contains(key);
        }

        String quote(String identifier) {
            if (identifierQuote.isEmpty() || identifier == null) return identifier;
            String escaped = identifier.replace(identifierQuote, identifierQuote + identifierQuote);
            return identifierQuote + escaped + identifierQuote;
        }

        void close() {
            try {
                connection.close();
            } catch (SQLException ignored) {
                // 关闭失败无处上报：进程随后就会退出
            }
        }
    }

    // 标准输出写不出来（例如主进程已关闭管道）时让进程以非零码退出，由主进程清理状态
    public static void main(String[] args) throws IOException {
        // 驱动偶尔会往标准输出写调试信息，响应统一走 FD 1 的独立流，并逐行 flush
        Writer out = new BufferedWriter(new OutputStreamWriter(
                new FileOutputStream(FileDescriptor.out), StandardCharsets.UTF_8));
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        Session session = null;
        String line;
        try {
            while ((line = in.readLine()) != null) {
                String trimmed = line.trim();
                if (trimmed.isEmpty()) continue;
                String id = "0";
                try {
                    Object parsed = Json.parse(trimmed);
                    if (!(parsed instanceof Map)) throw new BridgeException("BAD_REQUEST", "请求不是 JSON 对象");
                    @SuppressWarnings("unchecked") Map<String, Object> request = (Map<String, Object>) parsed;
                    id = string(request.get("id"), "0");
                    String op = string(request.get("op"), "");
                    Object result;
                    if ("open".equals(op)) {
                        if (session != null) session.close();
                        session = null;
                        session = open(request);
                        result = describe(session);
                    } else if ("close".equals(op)) {
                        if (session != null) session.close();
                        session = null;
                        result = new LinkedHashMap<String, Object>();
                    } else if ("ping".equals(op)) {
                        result = new LinkedHashMap<String, Object>();
                    } else if (session == null) {
                        throw new BridgeException("NOT_CONNECTED", "尚未建立连接，请先 open");
                    } else if ("tables".equals(op)) {
                        result = tables(session);
                    } else if ("columns".equals(op)) {
                        result = columns(session, request);
                    } else if ("query".equals(op)) {
                        result = query(session, request);
                    } else if ("explain".equals(op)) {
                        result = explain(session, request);
                    } else if ("sample".equals(op)) {
                        result = sample(session, request);
                    } else {
                        throw new BridgeException("UNKNOWN_OP", "未知的操作：" + op);
                    }
                    write(out, id, true, result);
                } catch (Throwable error) {
                    write(out, id, false, errorBody(error));
                }
            }
        } catch (Throwable fatal) {
            // 标准输入读不出来：进程已无法工作，输出一条诊断后以非零码退出
            write(out, "0", false, errorBody(fatal));
            System.exit(1);
        } finally {
            if (session != null) session.close();
        }
    }

    // ========== 各操作 ==========

    static Session open(Map<String, Object> request) throws Exception {
        List<Object> candidates = list(request.get("candidates"));
        if (candidates.isEmpty()) throw new BridgeException("BAD_REQUEST", "缺少连接串与驱动类");
        String user = string(request.get("user"), "");
        String password = string(request.get("password"), "");

        // 按候选顺序找第一个能加载的驱动类（同一产品的不同发行版驱动类名可能不同）
        Class<?> driverClass = null;
        String url = null;
        StringBuilder tried = new StringBuilder();
        for (Object item : candidates) {
            if (!(item instanceof Map)) continue;
            @SuppressWarnings("unchecked") Map<String, Object> candidate = (Map<String, Object>) item;
            String className = string(candidate.get("driverClass"), "");
            if (tried.length() > 0) tried.append(", ");
            tried.append(className);
            try {
                driverClass = Class.forName(className);
                url = string(candidate.get("url"), "");
                break;
            } catch (ClassNotFoundException notFound) {
                driverClass = null;
            }
        }
        if (driverClass == null) {
            throw new BridgeException("DRIVER_CLASS_NOT_FOUND",
                    "驱动 jar 里找不到驱动类（已尝试：" + tried + "）。请确认选择的是对应数据库的 JDBC 驱动");
        }

        int loginTimeout = (int) number(request.get("loginTimeoutSec"), 15);
        try {
            DriverManager.setLoginTimeout(Math.max(1, loginTimeout));
        } catch (Throwable ignored) {
            // 个别驱动不支持登录超时，退回依赖连接串里的超时参数
        }
        Properties properties = new Properties();
        if (!user.isEmpty()) properties.setProperty("user", user);
        properties.setProperty("password", password);
        Map<String, Object> extra = map(request.get("properties"));
        for (Map.Entry<String, Object> entry : extra.entrySet()) {
            if (entry.getValue() != null) properties.setProperty(entry.getKey(), string(entry.getValue(), ""));
        }

        Connection connection;
        try {
            connection = DriverManager.getConnection(url, properties);
        } catch (SQLException e) {
            String hint = codeOf(e, "CONNECT_FAILED").equals("CONNECT_FAILED") && e.getSQLState() != null
                    && e.getSQLState().startsWith("28")
                    ? "。这是认证失败：请核对用户名密码；若账号密码无误，可能是服务端要求的认证方式当前驱动不支持"
                    : "";
            throw new BridgeException("CONNECT_FAILED", "无法连接数据库：" + clip(e.getMessage()) + hint, e.getSQLState());
        }

        try {
            // 引擎侧只读：能生效的驱动在这里就把会话置为只读，失效也不影响后续（主进程护栏兜底）
            connection.setReadOnly(true);
            connection.setAutoCommit(true);
            return new Session(connection, list(request.get("includeSchemas")), list(request.get("excludeSchemas")));
        } catch (SQLException e) {
            try {
                connection.close();
            } catch (SQLException ignored) {
                // 建立后初始化失败：连接已不可用，关闭结果无需处理
            }
            throw new BridgeException("CONNECT_FAILED", "连接建立后初始化失败：" + clip(e.getMessage()), e.getSQLState());
        }
    }

    static Map<String, Object> describe(Session session) throws SQLException {
        DatabaseMetaData meta = session.meta;
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        result.put("productName", meta.getDatabaseProductName());
        result.put("productVersion", meta.getDatabaseProductVersion());
        result.put("driverName", meta.getDriverName());
        result.put("driverVersion", meta.getDriverVersion());
        return result;
    }

    /** 是否 PostgreSQL 系（含 GaussDB / openGauss / 金仓）：系统表注释要从 pg_catalog 读 */
    static boolean isPgFamily(Session session) {
        try {
            String product = string(session.meta.getDatabaseProductName(), "").toLowerCase(Locale.ROOT);
            return product.contains("postgresql") || product.contains("opengauss")
                    || product.contains("gaussdb") || product.contains("kingbase");
        } catch (SQLException unsupported) {
            return false;
        }
    }

    /** 把 schema 白名单拼成 SQL 的 IN 子句；无白名单返回空串（不做全库过滤） */
    static String schemaInClause(Session session, String column) {
        List<String> patterns = session.schemaPatterns();
        if (patterns.isEmpty() || patterns.size() == 1 && "%".equals(patterns.get(0))) return "";
        StringBuilder sb = new StringBuilder(" AND ").append(column).append(" IN (");
        boolean first = true;
        for (String pattern : patterns) {
            if (!first) sb.append(',');
            first = false;
            sb.append('\'').append(pattern.replace("'", "''")).append('\'');
        }
        return sb.append(')').toString();
    }

    /**
     * PostgreSQL 系批量读表注释。JDBC 的 getTables().REMARKS 在 PG 驱动上为空，
     * 中文注释实际存在 pg_description，用 obj_description 一条 SQL 取回。
     */
    static void fillPgTableComments(Session session, List<Map<String, Object>> tables) {
        if (tables.isEmpty() || !isPgFamily(session)) return;
        String sql =
            "SELECT n.nspname, c.relname, obj_description(c.oid, 'pg_class') AS cmt " +
            "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
            "WHERE c.relkind IN ('r','v','m','p') AND obj_description(c.oid, 'pg_class') IS NOT NULL" +
            schemaInClause(session, "n.nspname");
        Statement st = null;
        ResultSet rs = null;
        try {
            st = session.connection.createStatement();
            rs = st.executeQuery(sql);
            Map<String, String> comments = new LinkedHashMap<String, String>();
            while (rs.next()) {
                comments.put(string(rs.getString(1), "") + "\u0000" + string(rs.getString(2), ""),
                        string(rs.getString(3), ""));
            }
            for (Map<String, Object> table : tables) {
                String key = string(table.get("schema"), "") + "\u0000" + string(table.get("name"), "");
                String cmt = comments.get(key);
                if (cmt != null && !cmt.isEmpty()) table.put("comment", cmt);
            }
        } catch (SQLException unsupported) {
            // 系统表不可读：保留 JDBC REMARKS（可能为空），不影响扫描
        } finally {
            closeQuietly(rs);
            closeQuietly(st);
        }
    }

    static void closeQuietly(AutoCloseable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (Exception ignored) {
            // 关闭失败无处上报
        }
    }

    static Map<String, Object> tables(Session session) throws SQLException {
        List<Map<String, Object>> tables = new ArrayList<Map<String, Object>>();
        // 有 schema 白名单时逐个查，避免在万表级实例上枚举全库元数据
        for (String schemaPattern : session.schemaPatterns()) {
            ResultSet rows;
            try {
                rows = session.meta.getTables(null, schemaPattern, "%", TABLE_TYPES);
            } catch (SQLException unsupportedTypes) {
                // 个别驱动不认识 MATERIALIZED VIEW / BASE TABLE，退回不限定类型
                rows = session.meta.getTables(null, schemaPattern, "%", null);
            }
            try {
                while (rows.next()) {
                    String schema = rows.getString("TABLE_SCHEM");
                    if (!session.schemaVisible(schema)) continue;
                    String type = string(rows.getString("TABLE_TYPE"), "").toUpperCase(Locale.ROOT);
                    Map<String, Object> table = new LinkedHashMap<String, Object>();
                    table.put("schema", schema == null ? "" : schema);
                    table.put("name", rows.getString("TABLE_NAME"));
                    table.put("kind", type.contains("VIEW") ? "view" : "table");
                    table.put("comment", string(rows.getString("REMARKS"), ""));
                    // JDBC 标准接口不提供行数，统一留给上层按“未知”处理，避免逐表 count(*) 拖垮大库
                    table.put("rowCount", null);
                    tables.add(table);
                }
            } finally {
                rows.close();
            }
        }
        fillPgTableComments(session, tables);
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        result.put("tables", tables);
        return result;
    }

    /**
     * PostgreSQL 系（含 GaussDB / openGauss）批量查主键与外键。
     * 用一条 pg_catalog SQL 替换逐表 getPrimaryKeys（单表约 3.5s 往返），实测 228 表主键从 800s 降到 124ms。
     * 只处理已发现的表：columnByKey 的 key 是 schema\0table\0小写列名。
     * 返回 false 表示当前连接不是 PG 系或系统表不可读，调用方回退到标准元数据接口。
     */
    static boolean applyBulkKeys(Session session, Map<String, Map<String, Object>> columnByKey,
                                 List<Map<String, Object>> foreignKeys) throws SQLException {
        String product = string(session.meta.getDatabaseProductName(), "").toLowerCase(Locale.ROOT);
        boolean pgFamily = product.contains("postgresql") || product.contains("opengauss")
                || product.contains("gaussdb") || product.contains("kingbase");
        if (!pgFamily) return false;

        Statement st = session.connection.createStatement();
        try {
            // 主键：pg_constraint + pg_attribute，一条 SQL 拿全部表的主键列与序号
            String pkSql =
                "SELECT n.nspname, c.relname, a.attname, a.attnum " +
                "FROM pg_constraint con " +
                "JOIN pg_class c ON c.oid=con.conrelid " +
                "JOIN pg_namespace n ON n.oid=c.relnamespace " +
                "JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=con.conkey[1] " +
                "WHERE con.contype='p'";
            ResultSet pk = st.executeQuery(pkSql);
            try {
                while (pk.next()) {
                    markPrimaryKey(pk.getString(1), pk.getString(2), pk.getString(3), pk.getInt(4), columnByKey);
                }
            } finally {
                pk.close();
            }

            // 复合主键：展开多列（conkey 数组下标），同一约束内按顺序标记
            String compositeSql =
                "SELECT n.nspname, c.relname, a.attname, a.attnum, g.i AS pos " +
                "FROM pg_constraint con " +
                "JOIN pg_class c ON c.oid=con.conrelid " +
                "JOIN pg_namespace n ON n.oid=c.relnamespace " +
                "JOIN generate_subscripts(con.conkey,1) g(i) ON TRUE " +
                "JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=con.conkey[g.i] " +
                "WHERE con.contype='p' AND array_length(con.conkey,1)>1";
            try {
                ResultSet composite = st.executeQuery(compositeSql);
                try {
                    while (composite.next()) {
                        markPrimaryKey(composite.getString(1), composite.getString(2), composite.getString(3),
                                composite.getInt(5), columnByKey);
                    }
                } finally {
                    composite.close();
                }
            } catch (SQLException noComposite) {
                // 个别发行版不支持 generate_subscripts：单列主键已覆盖，复合主键退化为不标序号
            }

            // 外键：information_schema 批量（本库实测 3.7s，可接受；逐表 getImportedKeys 是 3.5s/表）
            String fkSql =
                "SELECT kcu.table_schema, kcu.table_name, kcu.constraint_name, " +
                "  kcu2.table_schema, kcu2.table_name, kcu2.column_name, kcu.ordinal_position, " +
                "  kcu.column_name " +
                "FROM information_schema.referential_constraints rc " +
                "JOIN information_schema.key_column_usage kcu " +
                "  ON kcu.constraint_catalog=rc.constraint_catalog AND kcu.constraint_schema=rc.constraint_schema " +
                " AND kcu.constraint_name=rc.constraint_name " +
                "JOIN information_schema.key_column_usage kcu2 " +
                "  ON kcu2.constraint_catalog=rc.unique_constraint_catalog AND kcu2.constraint_schema=rc.unique_constraint_schema " +
                " AND kcu2.constraint_name=rc.unique_constraint_name " +
                " AND kcu2.ordinal_position=kcu.ordinal_position " +
                "ORDER BY kcu.table_schema, kcu.table_name, kcu.constraint_name, kcu.ordinal_position";
            ResultSet fk = st.executeQuery(fkSql);
            Map<String, Map<String, Object>> byConstraint = new LinkedHashMap<String, Map<String, Object>>();
            try {
                while (fk.next()) {
                    String schema = string(fk.getString(1), "");
                    String table = string(fk.getString(2), "");
                    String constraint = string(fk.getString(3), "");
                    if (!columnByKey.containsKey(schema + "\u0000" + table + "\u0000" + string(fk.getString(8), "").toLowerCase(Locale.ROOT))) {
                        // 外键所在表不在本次发现的表集合里，跳过
                        continue;
                    }
                    String key = schema + "\u0000" + table + "\u0000" + constraint;
                    Map<String, Object> foreignKey = byConstraint.get(key);
                    if (foreignKey == null) {
                        foreignKey = new LinkedHashMap<String, Object>();
                        foreignKey.put("schema", schema);
                        foreignKey.put("table", table);
                        foreignKey.put("name", constraint);
                        foreignKey.put("columns", new ArrayList<Object>());
                        foreignKey.put("refSchema", string(fk.getString(4), ""));
                        foreignKey.put("refTable", string(fk.getString(5), ""));
                        foreignKey.put("refColumns", new ArrayList<Object>());
                        byConstraint.put(key, foreignKey);
                        foreignKeys.add(foreignKey);
                    }
                    ((List<Object>) foreignKey.get("columns")).add(string(fk.getString(8), ""));
                    ((List<Object>) foreignKey.get("refColumns")).add(string(fk.getString(6), ""));
                }
            } finally {
                fk.close();
            }
            fillPgColumnComments(session, columnByKey);
            return true;
        } finally {
            st.close();
        }
    }

    /**
     * PostgreSQL 系批量读字段注释。JDBC getColumns().REMARKS 在 PG 驱动上为空，
     * 注释存在 pg_description，用 col_description 一条 SQL 取回（实测 5767 列 <300ms）。
     */
    static void fillPgColumnComments(Session session, Map<String, Map<String, Object>> columnByKey) {
        if (columnByKey.isEmpty()) return;
        String sql =
            "SELECT n.nspname, c.relname, a.attname, col_description(c.oid, a.attnum) AS cmt " +
            "FROM pg_class c " +
            "JOIN pg_namespace n ON n.oid=c.relnamespace " +
            "JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped " +
            "WHERE col_description(c.oid, a.attnum) IS NOT NULL" +
            schemaInClause(session, "n.nspname");
        Statement st = null;
        ResultSet rs = null;
        try {
            st = session.connection.createStatement();
            rs = st.executeQuery(sql);
            while (rs.next()) {
                String key = string(rs.getString(1), "") + "\u0000" + string(rs.getString(2), "") +
                        "\u0000" + string(rs.getString(3), "").toLowerCase(Locale.ROOT);
                Map<String, Object> target = columnByKey.get(key);
                if (target != null) target.put("comment", string(rs.getString(4), ""));
            }
        } catch (SQLException unsupported) {
            // 系统表不可读：保留 JDBC REMARKS（可能为空），不影响扫描
        } finally {
            closeQuietly(rs);
            closeQuietly(st);
        }
    }

    /** 把一列标记为主键；只标记本次已发现的列，避免噪声 */
    static void markPrimaryKey(String schema, String table, String column, int position,
                               Map<String, Map<String, Object>> columnByKey) {
        if (column == null) return;
        Map<String, Object> target = columnByKey.get(
                string(schema, "") + "\u0000" + string(table, "") + "\u0000" + column.toLowerCase(Locale.ROOT));
        if (target == null) return;
        target.put("isPrimaryKey", true);
        target.put("primaryKeyPosition", position);
    }

    static Map<String, Object> columns(Session session, Map<String, Object> request) throws SQLException {
        String schema = string(request.get("schema"), "");
        String table = string(request.get("table"), "");
        List<String> schemaPatterns = schema.isEmpty()
                ? session.schemaPatterns() : Collections.singletonList(schema);
        List<Map<String, Object>> columns = new ArrayList<Map<String, Object>>();
        // 主键按 (schema, table, 列) 记位置；外键按 (schema, table, 约束名) 聚合多列
        Map<String, Map<String, Object>> columnByKey = new LinkedHashMap<String, Map<String, Object>>();
        Set<String> tableKeys = new LinkedHashSet<String>();
        // 白名单场景下逐 schema 查列，避免 getColumns(null,"%","%","%") 拖垮大库
        for (String schemaPattern : schemaPatterns) {
        ResultSet rows = session.meta.getColumns(null,
                schemaPattern,
                table.isEmpty() ? "%" : table,
                "%");
        try {
            while (rows.next()) {
                String tableSchema = string(rows.getString("TABLE_SCHEM"), "");
                String tableName = rows.getString("TABLE_NAME");
                if (!session.schemaVisible(tableSchema)) continue;
                String name = rows.getString("COLUMN_NAME");
                String type = rows.getString("TYPE_NAME");
                int size = (int) number(rows.getObject("COLUMN_SIZE"), 0);
                int digits = (int) number(rows.getObject("DECIMAL_DIGITS"), 0);
                StringBuilder dataType = new StringBuilder(string(type, ""));
                // 把长度 / 精度补进类型名，便于模型判断字段形态；类型名自带括号的不再重复
                if (size > 0 && dataType.indexOf("(") < 0 && needsSize(dataType.toString())) {
                    dataType.append('(').append(size);
                    if (digits > 0) dataType.append(',').append(digits);
                    dataType.append(')');
                }
                int nullableFlag = rows.getInt("NULLABLE");
                boolean wasNull = rows.wasNull();
                Map<String, Object> column = new LinkedHashMap<String, Object>();
                column.put("schema", tableSchema);
                column.put("table", tableName);
                column.put("name", name);
                column.put("dataType", dataType.toString());
                column.put("nullable", wasNull || nullableFlag != DatabaseMetaData.columnNoNulls);
                column.put("defaultValue", rows.getString("COLUMN_DEF"));
                column.put("comment", string(rows.getString("REMARKS"), ""));
                column.put("position", (int) number(rows.getObject("ORDINAL_POSITION"), 0));
                column.put("isPrimaryKey", false);
                column.put("primaryKeyPosition", 0);
                columns.add(column);
                columnByKey.put(tableSchema + "\u0000" + tableName + "\u0000" + (name == null ? "" : name.toLowerCase(Locale.ROOT)), column);
                tableKeys.add(tableSchema + "\u0000" + tableName);
            }
        } finally {
            rows.close();
        }
        }

        List<Map<String, Object>> foreignKeys = new ArrayList<Map<String, Object>>();
        // 逐表调 getPrimaryKeys/getImportedKeys 在 GaussDB 上单表约 3.5s 往返，228 表要 800s。
        // PostgreSQL 系优先走 pg_catalog 批量查询（实测主键 124ms）；失败再回退逐表逻辑并限量。
        boolean bulkKeys = false;
        try {
            bulkKeys = applyBulkKeys(session, columnByKey, foreignKeys);
        } catch (Throwable bulkFailure) {
            // 非 PG 方言或系统表权限受限：回退到标准 JDBC 元数据接口
            foreignKeys.clear();
        }
        if (!bulkKeys) {
            int keyBudget = Math.min(tableKeys.size(), MAX_KEY_TABLES);
            int examined = 0;
            for (String tableKey : tableKeys) {
                if (examined++ >= keyBudget) break;
                int split = tableKey.indexOf('\u0000');
                String tableSchema = tableKey.substring(0, split);
                String tableName = tableKey.substring(split + 1);
                try {
                    ResultSet primary = session.meta.getPrimaryKeys(null, tableSchema, tableName);
                    try {
                        while (primary.next()) {
                            String column = primary.getString("COLUMN_NAME");
                            Map<String, Object> target = columnByKey.get(
                                    tableSchema + "\u0000" + tableName + "\u0000" + (column == null ? "" : column.toLowerCase(Locale.ROOT)));
                            if (target != null) {
                                target.put("isPrimaryKey", true);
                                target.put("primaryKeyPosition", (int) number(primary.getObject("KEY_SEQ"), 0));
                            }
                        }
                    } finally {
                        primary.close();
                    }
                } catch (SQLException unsupported) {
                    // 驱动不支持主键元数据：字段照常返回，只是不标主键
                }
                try {
                    ResultSet imported = session.meta.getImportedKeys(null, tableSchema, tableName);
                    Map<String, Map<String, Object>> byConstraint = new LinkedHashMap<String, Map<String, Object>>();
                    try {
                        while (imported.next()) {
                            String constraint = string(imported.getString("FK_NAME"), "");
                            String key = constraint.isEmpty() ? imported.getString("FKCOLUMN_NAME") : constraint;
                            Map<String, Object> foreignKey = byConstraint.get(key);
                            if (foreignKey == null) {
                                foreignKey = new LinkedHashMap<String, Object>();
                                foreignKey.put("schema", tableSchema);
                                foreignKey.put("table", tableName);
                                foreignKey.put("name", constraint);
                                foreignKey.put("columns", new ArrayList<Object>());
                                foreignKey.put("refSchema", string(imported.getString("PKTABLE_SCHEM"), ""));
                                foreignKey.put("refTable", imported.getString("PKTABLE_NAME"));
                                foreignKey.put("refColumns", new ArrayList<Object>());
                                byConstraint.put(key, foreignKey);
                                foreignKeys.add(foreignKey);
                            }
                            ((List<Object>) foreignKey.get("columns")).add(imported.getString("FKCOLUMN_NAME"));
                            ((List<Object>) foreignKey.get("refColumns")).add(imported.getString("PKCOLUMN_NAME"));
                        }
                    } finally {
                        imported.close();
                    }
                } catch (SQLException unsupported) {
                    // 驱动不支持外键元数据：跳过
                }
            }
        }

        Map<String, Object> result = new LinkedHashMap<String, Object>();
        result.put("columns", columns);
        result.put("foreignKeys", foreignKeys);
        return result;
    }

    /** 只有字符 / 二进制 / 精确数值这类“长度有意义”的类型才补括号，避免出现 INT(10)、TIMESTAMP(26) 这类噪声 */
    static boolean needsSize(String typeName) {
        String upper = typeName.toUpperCase(Locale.ROOT);
        return upper.contains("CHAR") || upper.contains("BINARY") || upper.contains("RAW")
                || upper.contains("DECIMAL") || upper.contains("NUMERIC") || upper.contains("NUMBER")
                || upper.contains("BIT") && !upper.contains("BITVAR");
    }

    static Map<String, Object> query(Session session, Map<String, Object> request) throws SQLException, BridgeException {
        String sql = string(request.get("sql"), "");
        int maxRows = (int) Math.max(1, number(request.get("maxRows"), 100));
        int timeoutSec = (int) Math.max(1, number(request.get("timeoutSec"), 15));
        if (sql.trim().isEmpty()) throw new BridgeException("BAD_REQUEST", "SQL 不能为空");

        Map<String, Object> result = new LinkedHashMap<String, Object>();
        Statement statement = session.connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY);
        try {
            applyLimits(statement, maxRows + 1, timeoutSec);
            boolean hasResultSet = statement.execute(sql);
            if (!hasResultSet) {
                result.put("columns", new ArrayList<Object>());
                result.put("rows", new ArrayList<Object>());
                result.put("truncated", false);
                return result;
            }
            ResultSet rows = statement.getResultSet();
            List<Object> columns = new ArrayList<Object>();
            List<Object> data = new ArrayList<Object>();
            ResultSetMetaData meta = rows.getMetaData();
            for (int i = 1; i <= meta.getColumnCount(); i++) {
                String label = meta.getColumnLabel(i);
                columns.add(label == null || label.isEmpty() ? meta.getColumnName(i) : label);
            }
            while (rows.next() && data.size() <= maxRows) {
                List<Object> row = new ArrayList<Object>(meta.getColumnCount());
                for (int i = 1; i <= meta.getColumnCount(); i++) row.add(jsonValue(rows.getObject(i)));
                data.add(row);
            }
            boolean truncated = data.size() > maxRows;
            if (truncated) data.remove(data.size() - 1);
            result.put("columns", columns);
            result.put("rows", data);
            result.put("truncated", truncated);
            return result;
        } finally {
            try {
                statement.close();
            } catch (SQLException ignored) {
                // 语句关闭失败不影响已读取的结果
            }
        }
    }

    static Map<String, Object> explain(Session session, Map<String, Object> request) throws SQLException {
        String sql = string(request.get("sql"), "");
        String prefix = string(request.get("prefix"), "EXPLAIN");
        int timeoutSec = (int) Math.max(1, number(request.get("timeoutSec"), 15));
        Statement statement = session.connection.createStatement();
        try {
            applyLimits(statement, MAX_PLAN_ROWS, timeoutSec);
            ResultSet rows = statement.executeQuery(prefix + " " + sql);
            StringBuilder plan = new StringBuilder();
            int width = rows.getMetaData().getColumnCount();
            while (rows.next()) {
                if (plan.length() > 0) plan.append('\n');
                for (int i = 1; i <= width; i++) {
                    String cell = string(rows.getString(i), "");
                    if (i > 1 && cell.isEmpty()) continue;
                    if (i > 1) plan.append(" | ");
                    plan.append(cell);
                }
            }
            Map<String, Object> result = new LinkedHashMap<String, Object>();
            result.put("plan", plan.length() == 0 ? "(empty)" : plan.toString());
            return result;
        } finally {
            try {
                statement.close();
            } catch (SQLException ignored) {
                // 同上
            }
        }
    }

    static Map<String, Object> sample(Session session, Map<String, Object> request) throws SQLException, BridgeException {
        String schema = string(request.get("schema"), "");
        String table = string(request.get("table"), "");
        int limit = (int) Math.max(1, Math.min(10, number(request.get("limit"), 3)));
        if (table.isEmpty()) throw new BridgeException("BAD_REQUEST", "缺少表名");
        String qualified = schema.isEmpty() ? session.quote(table) : session.quote(schema) + "." + session.quote(table);
        Map<String, Object> query = new LinkedHashMap<String, Object>();
        query.put("sql", "SELECT * FROM " + qualified);
        query.put("maxRows", limit);
        query.put("timeoutSec", number(request.get("timeoutSec"), 15));
        return query(session, query);
    }

    static void applyLimits(Statement statement, int maxRows, int timeoutSec) {
        try {
            statement.setMaxRows(maxRows);
        } catch (Throwable ignored) {
            // 驱动不支持时由多读一行 + 循环上限兜底
        }
        try {
            statement.setQueryTimeout(timeoutSec);
        } catch (Throwable ignored) {
            // 驱动不支持时由主进程侧的硬超时兜底
        }
        try {
            statement.setFetchSize(Math.min(maxRows, 500));
        } catch (Throwable ignored) {
            // 仅影响取数节奏
        }
    }

    // ========== 取值转换 ==========

    /** 把 JDBC 返回值转成可 JSON 序列化、且不丢精度形态的值 */
    static Object jsonValue(Object value) throws SQLException {
        if (value == null) return null;
        if (value instanceof String || value instanceof Boolean) return value;
        if (value instanceof BigDecimal) return ((BigDecimal) value).toPlainString();
        if (value instanceof BigInteger) return value.toString();
        if (value instanceof Float || value instanceof Double) {
            double number = ((Number) value).doubleValue();
            return Double.isNaN(number) || Double.isInfinite(number) ? null : (Object) Double.valueOf(number);
        }
        if (value instanceof Number) {
            // 超出 JS 安全整数范围的整数转成字符串，避免主进程解析时丢精度
            long raw = ((Number) value).longValue();
            return Math.abs(raw) > 9007199254740992L ? Long.toString(raw) : (Object) Long.valueOf(raw);
        }
        if (value instanceof byte[]) return "[BLOB " + ((byte[]) value).length + " 字节]";
        if (value instanceof java.sql.Timestamp || value instanceof java.sql.Date || value instanceof java.sql.Time) {
            // 按驱动返回的原样文本，不做时区换算
            return value.toString();
        }
        if (value instanceof java.util.Date) return value.toString();
        return String.valueOf(value);
    }

    // ========== 错误映射 ==========

    static Map<String, Object> errorBody(Throwable error) {
        Map<String, Object> body = new LinkedHashMap<String, Object>();
        String code;
        String sqlState = null;
        if (error instanceof BridgeException) {
            BridgeException bridge = (BridgeException) error;
            code = bridge.code;
            sqlState = bridge.sqlState;
        } else if (error instanceof SQLException) {
            SQLException sql = (SQLException) error;
            code = codeOf(sql, "QUERY_FAILED");
            sqlState = sql.getSQLState();
        } else {
            code = "BRIDGE_FAILED";
        }
        body.put("code", code);
        if (sqlState != null) body.put("sqlState", sqlState);
        body.put("error", clip(error.getMessage() == null ? error.toString() : error.getMessage()));
        return body;
    }

    /** SQLState → 错误码。不同数据库的 SQLState 不完全一致，消息关键字作为超时与权限的兜底 */
    static String codeOf(SQLException error, String fallback) {
        String state = error.getSQLState();
        String message = error.getMessage() == null ? "" : error.getMessage().toLowerCase(Locale.ROOT);
        if (state != null) {
            if (state.startsWith("08") || state.startsWith("28")) return "CONNECT_FAILED";
            if (state.equals("HYT00") || state.equals("S1T00") || state.equals("57014") || state.equals("57P01") || state.equals("57P03")) {
                return "QUERY_TIMEOUT";
            }
            if (state.equals("42501") || (state.equals("42000") && (message.contains("permission") || message.contains("denied")))) {
                return "PERMISSION_DENIED";
            }
            // 42 开头：语法错误、表或列不存在等
            if (state.startsWith("42")) return "SYNTAX_ERROR";
        }
        if (message.contains("timed out") || message.contains("timeout") || message.contains("超时")
                || message.contains("query execution was interrupted") || message.contains("cancelled")) {
            return "QUERY_TIMEOUT";
        }
        return fallback;
    }

    static String clip(String text) {
        String cleaned = text == null ? "" : text.replaceAll("\\s+", " ").trim();
        return cleaned.length() > MAX_ERROR_CHARS ? cleaned.substring(0, MAX_ERROR_CHARS) + "…" : cleaned;
    }

    static void write(Writer out, String id, boolean ok, Object body) throws IOException {
        Map<String, Object> response = new LinkedHashMap<String, Object>();
        response.put("id", id);
        response.put("ok", Boolean.valueOf(ok));
        if (ok) response.put("data", body);
        else response.putAll((Map<String, Object>) body);
        synchronized (out) {
            out.write(Json.stringify(response));
            out.write('\n');
            out.flush();
        }
    }

    // ========== 小工具 ==========

    static String string(Object value, String fallback) {
        return value == null ? fallback : value.toString();
    }

    static double number(Object value, double fallback) {
        return value instanceof Number ? ((Number) value).doubleValue() : fallback;
    }

    static List<Object> list(Object value) {
        return value instanceof List ? (List<Object>) value : new ArrayList<Object>();
    }

    static Map<String, Object> map(Object value) {
        return value instanceof Map ? (Map<String, Object>) value : new LinkedHashMap<String, Object>();
    }

    // ========== 极简 JSON：只覆盖本协议用到的形态，避免引入任何第三方依赖 ==========

    static final class Json {
        private final String text;
        private int index;

        private Json(String text) {
            this.text = text;
        }

        static Object parse(String text) throws BridgeException {
            try {
                Json parser = new Json(text);
                parser.skipWhitespace();
                Object value = parser.readValue();
                parser.skipWhitespace();
                if (parser.index != parser.text.length()) throw new IllegalArgumentException("末尾有多余内容");
                return value;
            } catch (RuntimeException error) {
                throw new BridgeException("BAD_REQUEST", "请求不是合法 JSON：" + error.getMessage());
            }
        }

        static String stringify(Object value) {
            StringBuilder out = new StringBuilder();
            writeValue(out, value);
            return out.toString();
        }

        private void skipWhitespace() {
            while (index < text.length() && Character.isWhitespace(text.charAt(index))) index++;
        }

        private char current() {
            if (index >= text.length()) throw new IllegalArgumentException("意外的结尾");
            return text.charAt(index);
        }

        private Object readValue() {
            char head = current();
            switch (head) {
                case '{': return readObject();
                case '[': return readArray();
                case '"': return readString();
                case 't': expect("true"); return Boolean.valueOf(true);
                case 'f': expect("false"); return Boolean.valueOf(false);
                case 'n': expect("null"); return null;
                default: return readNumber();
            }
        }

        private void expect(String literal) {
            if (!text.startsWith(literal, index)) throw new IllegalArgumentException("非法字面量");
            index += literal.length();
        }

        private Map<String, Object> readObject() {
            Map<String, Object> result = new LinkedHashMap<String, Object>();
            index++;
            skipWhitespace();
            if (current() == '}') {
                index++;
                return result;
            }
            while (true) {
                skipWhitespace();
                if (current() != '"') throw new IllegalArgumentException("键必须是字符串");
                String key = readString();
                skipWhitespace();
                if (current() != ':') throw new IllegalArgumentException("缺少冒号");
                index++;
                skipWhitespace();
                result.put(key, readValue());
                skipWhitespace();
                char next = current();
                index++;
                if (next == '}') return result;
                if (next != ',') throw new IllegalArgumentException("缺少逗号或右花括号");
            }
        }

        private List<Object> readArray() {
            List<Object> result = new ArrayList<Object>();
            index++;
            skipWhitespace();
            if (current() == ']') {
                index++;
                return result;
            }
            while (true) {
                skipWhitespace();
                result.add(readValue());
                skipWhitespace();
                char next = current();
                index++;
                if (next == ']') return result;
                if (next != ',') throw new IllegalArgumentException("缺少逗号或右方括号");
            }
        }

        private String readString() {
            index++;
            StringBuilder result = new StringBuilder();
            while (true) {
                char c = current();
                index++;
                if (c == '"') return result.toString();
                if (c == '\\') {
                    char escaped = current();
                    index++;
                    switch (escaped) {
                        case '"': result.append('"'); break;
                        case '\\': result.append('\\'); break;
                        case '/': result.append('/'); break;
                        case 'b': result.append('\b'); break;
                        case 'f': result.append('\f'); break;
                        case 'n': result.append('\n'); break;
                        case 'r': result.append('\r'); break;
                        case 't': result.append('\t'); break;
                        case 'u':
                            if (index + 4 > text.length()) throw new IllegalArgumentException("非法的 Unicode 转义");
                            result.append((char) Integer.parseInt(text.substring(index, index + 4), 16));
                            index += 4;
                            break;
                        default: throw new IllegalArgumentException("非法的转义字符");
                    }
                } else {
                    result.append(c);
                }
            }
        }

        private Object readNumber() {
            int start = index;
            if (current() == '-') index++;
            while (index < text.length()) {
                char c = text.charAt(index);
                if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-') index++;
                else break;
            }
            String raw = text.substring(start, index);
            if (raw.isEmpty() || raw.equals("-")) throw new IllegalArgumentException("非法的数字");
            return raw.indexOf('.') < 0 && raw.toLowerCase(Locale.ROOT).indexOf('e') < 0
                    ? (Object) Long.valueOf(raw)
                    : (Object) Double.valueOf(raw);
        }

        private static void writeValue(StringBuilder out, Object value) {
            if (value == null) {
                out.append("null");
            } else if (value instanceof String) {
                writeString(out, (String) value);
            } else if (value instanceof Boolean) {
                out.append(((Boolean) value).booleanValue() ? "true" : "false");
            } else if (value instanceof Double || value instanceof Float) {
                double number = ((Number) value).doubleValue();
                if (Double.isNaN(number) || Double.isInfinite(number)) out.append("null");
                else out.append(Double.toString(number));
            } else if (value instanceof Number) {
                out.append(value.toString());
            } else if (value instanceof Map) {
                out.append('{');
                boolean first = true;
                for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                    if (!first) out.append(',');
                    first = false;
                    writeString(out, String.valueOf(entry.getKey()));
                    out.append(':');
                    writeValue(out, entry.getValue());
                }
                out.append('}');
            } else if (value instanceof List) {
                out.append('[');
                boolean first = true;
                for (Object item : (List<?>) value) {
                    if (!first) out.append(',');
                    first = false;
                    writeValue(out, item);
                }
                out.append(']');
            } else {
                writeString(out, String.valueOf(value));
            }
        }

        private static void writeString(StringBuilder out, String text) {
            out.append('"');
            for (int i = 0; i < text.length(); i++) {
                char c = text.charAt(i);
                switch (c) {
                    case '"': out.append("\\\""); break;
                    case '\\': out.append("\\\\"); break;
                    case '\n': out.append("\\n"); break;
                    case '\r': out.append("\\r"); break;
                    case '\t': out.append("\\t"); break;
                    case '\b': out.append("\\b"); break;
                    case '\f': out.append("\\f"); break;
                    default:
                        // 控制字符必须转义，否则主进程按行切分会出错
                        if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
                        else out.append(c);
                }
            }
            out.append('"');
        }
    }
}
