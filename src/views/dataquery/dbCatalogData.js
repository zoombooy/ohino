/** 由 scripts/build-db-catalog.mjs 从 DBX (Apache-2.0) 类型定义生成，勿手工编辑。 */
export default [
  {
    "id": "mysql",
    "name": "MySQL",
    "category": "relational",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/mysql.svg",
    "supported": true
  },
  {
    "id": "postgres",
    "name": "PostgreSQL",
    "category": "relational",
    "driverId": "postgres",
    "defaultPort": 5432,
    "iconFile": "/icons/database/postgres.svg",
    "supported": true
  },
  {
    "id": "cloudberry",
    "name": "Apache Cloudberry",
    "category": "analytics",
    "driverId": "postgres",
    "defaultPort": 5432,
    "iconFile": "/icons/database/cloudberry.svg",
    "supported": true
  },
  {
    "id": "opentenbase",
    "name": "OpenTenBase",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 11000,
    "iconFile": "/icons/database/opentenbase.svg",
    "supported": true
  },
  {
    "id": "redis",
    "name": "Redis",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 6379,
    "iconFile": "/icons/database/redis.svg",
    "supported": false
  },
  {
    "id": "sqlite",
    "name": "SQLite",
    "category": "local",
    "driverId": "sqlite",
    "defaultPort": "",
    "iconFile": "/icons/database/sqlite.svg",
    "supported": true
  },
  {
    "id": "rqlite",
    "name": "RQLite",
    "category": "local",
    "driverId": "sqlite",
    "defaultPort": 4001,
    "iconFile": "/icons/database/rqlite.png",
    "supported": true
  },
  {
    "id": "turso",
    "name": "Turso",
    "category": "local",
    "driverId": "sqlite",
    "defaultPort": 443,
    "iconFile": "/icons/database/turso.png",
    "supported": true
  },
  {
    "id": "cloudflare-d1",
    "name": "Cloudflare D1",
    "category": "local",
    "driverId": "sqlite",
    "defaultPort": 443,
    "iconFile": "/icons/database/cloudflare-d1.svg",
    "supported": true
  },
  {
    "id": "duckdb",
    "name": "DuckDB",
    "category": "local",
    "driverId": "jdbc",
    "defaultPort": "",
    "iconFile": "/icons/database/duckdb.svg",
    "supported": true
  },
  {
    "id": "access",
    "name": "Microsoft Access",
    "category": "local",
    "driverId": "jdbc",
    "defaultPort": "",
    "iconFile": "/icons/database/access.png",
    "supported": true
  },
  {
    "id": "mongodb",
    "name": "MongoDB",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 27017,
    "iconFile": "/icons/database/mongodb.svg",
    "supported": false
  },
  {
    "id": "dynamodb",
    "name": "Amazon DynamoDB",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 443,
    "iconFile": "/icons/database/dynamodb.svg",
    "supported": false
  },
  {
    "id": "clickhouse",
    "name": "ClickHouse",
    "category": "analytics",
    "driverId": "clickhouse",
    "defaultPort": 8123,
    "iconFile": "/icons/database/clickhouse.svg",
    "supported": true
  },
  {
    "id": "sqlserver",
    "name": "SQL Server",
    "category": "relational",
    "driverId": "mssql",
    "defaultPort": 1433,
    "iconFile": "/icons/database/sqlserver.svg",
    "supported": true
  },
  {
    "id": "oracle",
    "name": "Oracle",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 1521,
    "jdbcUrlTemplate": "jdbc:oracle:thin:@{host}:{port}:{database}",
    "driverClass": "oracle.jdbc.OracleDriver",
    "dialect": "oracle",
    "iconFile": "/icons/database/oracle.svg",
    "supported": true
  },
  {
    "id": "elasticsearch",
    "name": "Elasticsearch",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 9200,
    "iconFile": "/icons/database/elasticsearch.svg",
    "supported": false
  },
  {
    "id": "easysearch",
    "name": "Easysearch",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 9200,
    "iconFile": "/icons/database/easysearch.svg",
    "supported": false
  },
  {
    "id": "solr",
    "name": "Apache Solr",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 8983,
    "iconFile": "/icons/database/solr.svg",
    "supported": false
  },
  {
    "id": "couchdb",
    "name": "Apache CouchDB",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 5984,
    "iconFile": "/icons/database/couchdb.svg",
    "supported": false
  },
  {
    "id": "meilisearch",
    "name": "Meilisearch",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 7700,
    "iconFile": "/icons/database/meilisearch.svg",
    "supported": false
  },
  {
    "id": "hbase",
    "name": "Apache HBase",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 8080,
    "iconFile": "/icons/database/hbase.svg",
    "supported": true
  },
  {
    "id": "qdrant",
    "name": "Qdrant",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 6333,
    "iconFile": "/icons/database/qdrant.svg",
    "supported": false
  },
  {
    "id": "milvus",
    "name": "Milvus",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 19530,
    "iconFile": "/icons/database/milvus.png",
    "supported": false
  },
  {
    "id": "weaviate",
    "name": "Weaviate",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 8080,
    "iconFile": "/icons/database/weaviate.svg",
    "supported": false
  },
  {
    "id": "chromadb",
    "name": "ChromaDB",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 8000,
    "iconFile": "/icons/database/chromadb.svg",
    "supported": false
  },
  {
    "id": "mariadb",
    "name": "MariaDB",
    "category": "relational",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/mariadb.svg",
    "supported": true
  },
  {
    "id": "tidb",
    "name": "TiDB",
    "category": "domestic",
    "driverId": "mysql",
    "defaultPort": 4000,
    "iconFile": "/icons/database/tidb.svg",
    "supported": true
  },
  {
    "id": "oceanbase",
    "name": "OceanBase",
    "category": "domestic",
    "driverId": "mysql",
    "defaultPort": 2883,
    "iconFile": "/icons/database/oceanbase.svg",
    "supported": true
  },
  {
    "id": "goldendb",
    "name": "金篆 GoldenDB",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 3306,
    "iconFile": "/icons/database/goldendb.png",
    "supported": true
  },
  {
    "id": "databend",
    "name": "Databend",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 8000,
    "iconFile": "/icons/database/databend.svg",
    "supported": true
  },
  {
    "id": "tdsql",
    "name": "TDSQL",
    "category": "domestic",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/tdsql.svg",
    "supported": true
  },
  {
    "id": "polardb",
    "name": "PolarDB (MySQL)",
    "category": "domestic",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/polardb.webp",
    "supported": true
  },
  {
    "id": "greatsql",
    "name": "GreatSQL",
    "category": "domestic",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/greatsql.webp",
    "supported": true
  },
  {
    "id": "databricks",
    "name": "Databricks SQL",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 443,
    "iconFile": "/icons/database/databricks.svg",
    "supported": true
  },
  {
    "id": "saphana",
    "name": "SAP HANA",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 30015,
    "iconFile": "/icons/database/saphana.svg",
    "supported": true
  },
  {
    "id": "teradata",
    "name": "Teradata",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 1025,
    "iconFile": "/icons/database/teradata.svg",
    "supported": true
  },
  {
    "id": "vertica",
    "name": "Vertica",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 5433,
    "iconFile": "/icons/database/vertica.webp",
    "supported": true
  },
  {
    "id": "firebird",
    "name": "Firebird",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 3050,
    "jdbcUrlTemplate": "jdbc:firebirdsql://{host}:{port}/{database}",
    "driverClass": "org.firebirdsql.jdbc.FBDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/firebird.svg",
    "supported": true
  },
  {
    "id": "exasol",
    "name": "Exasol",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 8563,
    "iconFile": "/icons/database/exasol.svg",
    "supported": true
  },
  {
    "id": "gbase",
    "name": "南大通用 GBase",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 5258,
    "iconFile": "/icons/database/gbase.png",
    "supported": true
  },
  {
    "id": "opengauss",
    "name": "openGauss",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 5432,
    "jdbcUrlTemplate": "jdbc:opengauss://{host}:{port}/{database}",
    "driverClass": "org.opengauss.Driver",
    "dialect": "gaussdb",
    "driverHint": "真机验证：请导入 openGauss JDBC 6.0.6 驱动 JAR，驱动类填 org.postgresql.Driver；PostgreSQL 官方驱动会在 GaussDB 的 SCRAM 认证阶段失败。",
    "iconFile": "/icons/database/opengauss.svg",
    "supported": true
  },
  {
    "id": "gaussdb",
    "name": "GaussDB",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 5432,
    "jdbcUrlTemplate": "jdbc:postgresql://{host}:{port}/{database}",
    "driverClass": "org.postgresql.Driver",
    "dialect": "gaussdb",
    "driverHint": "真机验证：请导入 openGauss JDBC 6.0.6 驱动 JAR，驱动类填 org.postgresql.Driver；PostgreSQL 官方驱动会在 GaussDB 的 SCRAM 认证阶段失败。",
    "iconFile": "/icons/database/gaussdb.svg",
    "supported": true
  },
  {
    "id": "kwdb",
    "name": "KWDB",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 26257,
    "iconFile": "/icons/database/kwdb.svg",
    "supported": true
  },
  {
    "id": "questdb",
    "name": "QuestDB",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 8812,
    "iconFile": "/icons/database/questdb.svg",
    "supported": true
  },
  {
    "id": "kingbase",
    "name": "金仓KingbaseES",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 54321,
    "jdbcUrlTemplate": "jdbc:kingbase8://{host}:{port}/{database}",
    "driverClass": "com.kingbase8.Driver",
    "dialect": "postgres",
    "iconFile": "/icons/database/kingbase.svg",
    "supported": true
  },
  {
    "id": "highgo",
    "name": "瀚高 HighGo",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 5866,
    "iconFile": "/icons/database/highgo.png",
    "supported": true
  },
  {
    "id": "uxdb",
    "name": "优炫 UXDB",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 52025,
    "iconFile": "/icons/database/uxdb.svg",
    "supported": true
  },
  {
    "id": "yashandb",
    "name": "崖山 YashanDB",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 1688,
    "iconFile": "/icons/database/yashandb.png",
    "supported": true
  },
  {
    "id": "vastbase",
    "name": "海量 Vastbase",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 5432,
    "iconFile": "/icons/database/vastbase.svg",
    "supported": true
  },
  {
    "id": "doris",
    "name": "Doris",
    "category": "analytics",
    "driverId": "mysql",
    "defaultPort": 9030,
    "iconFile": "/icons/database/doris.svg",
    "supported": true
  },
  {
    "id": "selectdb",
    "name": "SelectDB",
    "category": "analytics",
    "driverId": "mysql",
    "defaultPort": 9030,
    "iconFile": "/icons/database/selectdb.svg",
    "supported": true
  },
  {
    "id": "starrocks",
    "name": "StarRocks",
    "category": "analytics",
    "driverId": "mysql",
    "defaultPort": 9030,
    "iconFile": "/icons/database/starrocks.svg",
    "supported": true
  },
  {
    "id": "manticoresearch",
    "name": "Manticore Search",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 9306,
    "iconFile": "/icons/database/manticoresearch.png",
    "supported": false
  },
  {
    "id": "redshift",
    "name": "Redshift",
    "category": "analytics",
    "driverId": "postgres",
    "defaultPort": 5439,
    "iconFile": "/icons/database/redshift.svg",
    "supported": true
  },
  {
    "id": "cockroachdb",
    "name": "CockroachDB",
    "category": "relational",
    "driverId": "postgres",
    "defaultPort": 26257,
    "iconFile": "/icons/database/cockroachdb.svg",
    "supported": true
  },
  {
    "id": "dm",
    "name": "达梦 Dameng",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 5236,
    "jdbcUrlTemplate": "jdbc:dm://{host}:{port}/{database}",
    "driverClass": "dm.jdbc.driver.DmDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/dm.svg",
    "supported": true
  },
  {
    "id": "h2",
    "name": "H2",
    "category": "local",
    "driverId": "jdbc",
    "defaultPort": 9092,
    "jdbcUrlTemplate": "jdbc:h2:tcp://{host}:{port}/{database}",
    "driverClass": "org.h2.Driver",
    "dialect": "generic",
    "iconFile": "/icons/database/h2.svg",
    "supported": true
  },
  {
    "id": "snowflake",
    "name": "Snowflake",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 443,
    "jdbcUrlTemplate": "jdbc:snowflake://{host}/{database}",
    "driverClass": "net.snowflake.client.jdbc.SnowflakeDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/snowflake.svg",
    "supported": true
  },
  {
    "id": "trino",
    "name": "Trino",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 8080,
    "jdbcUrlTemplate": "jdbc:trino://{host}:{port}/{database}",
    "driverClass": "io.trino.jdbc.TrinoDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/trino.svg",
    "supported": true
  },
  {
    "id": "prestosql",
    "name": "PrestoSQL",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 8080,
    "jdbcUrlTemplate": "jdbc:presto://{host}:{port}/{database}",
    "driverClass": "com.facebook.presto.jdbc.PrestoDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/presto.svg",
    "supported": true
  },
  {
    "id": "hive",
    "name": "Hive",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 10000,
    "jdbcUrlTemplate": "jdbc:hive2://{host}:{port}/{database}",
    "driverClass": "org.apache.hive.jdbc.HiveDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/hive.svg",
    "supported": true
  },
  {
    "id": "kyuubi",
    "name": "Apache Kyuubi",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 10009,
    "jdbcUrlTemplate": "jdbc:hive2://{host}:{port}/{database}",
    "driverClass": "org.apache.hive.jdbc.HiveDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/kyuubi.png",
    "supported": true
  },
  {
    "id": "transwarp-inceptor",
    "name": "星环Inceptor",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 10000,
    "jdbcUrlTemplate": "jdbc:hive2://{host}:{port}/{database}",
    "driverClass": "org.apache.hive.jdbc.HiveDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/transwarp-inceptor.png",
    "supported": true
  },
  {
    "id": "argo",
    "name": "ArgoDB",
    "category": "domestic",
    "driverId": "jdbc",
    "defaultPort": 10000,
    "jdbcUrlTemplate": "jdbc:hive2://{host}:{port}/{database}",
    "driverClass": "org.apache.hive.jdbc.HiveDriver",
    "dialect": "generic",
    "iconFile": "/icons/database/hive.svg",
    "supported": true
  },
  {
    "id": "impala",
    "name": "Apache Impala",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 21050,
    "iconFile": "/icons/database/impala.svg",
    "supported": true
  },
  {
    "id": "spark",
    "name": "Apache Spark",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 10015,
    "iconFile": "/icons/database/spark-logo.png",
    "supported": true
  },
  {
    "id": "db2",
    "name": "DB2",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 50000,
    "jdbcUrlTemplate": "jdbc:db2://{host}:{port}/{database}",
    "driverClass": "com.ibm.db2.jcc.DB2Driver",
    "dialect": "generic",
    "iconFile": "/icons/database/db2.svg",
    "supported": true
  },
  {
    "id": "informix",
    "name": "Informix",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 9088,
    "iconFile": "/icons/database/informix.svg",
    "supported": true
  },
  {
    "id": "dremio",
    "name": "Dremio",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 31010,
    "iconFile": "/icons/database/dremio.svg",
    "supported": true
  },
  {
    "id": "jdbcx",
    "name": "JDBCX",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": "",
    "iconFile": "/icons/database/jdbcx.svg",
    "supported": true
  },
  {
    "id": "neo4j",
    "name": "Neo4j",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 7687,
    "iconFile": "/icons/database/neo4j.svg",
    "supported": false
  },
  {
    "id": "nebula",
    "name": "NebulaGraph",
    "category": "graph",
    "driverId": "jdbc",
    "defaultPort": 9669,
    "iconFile": "/icons/database/nebula.png",
    "supported": false
  },
  {
    "id": "cassandra",
    "name": "Cassandra",
    "category": "document",
    "driverId": "jdbc",
    "defaultPort": 9042,
    "iconFile": "/icons/database/cassandra.svg",
    "supported": false
  },
  {
    "id": "bigquery",
    "name": "BigQuery",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 443,
    "iconFile": "/icons/database/bigquery.svg",
    "supported": true
  },
  {
    "id": "spanner",
    "name": "Cloud Spanner",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 443,
    "iconFile": "/icons/database/spanner.svg",
    "supported": true
  },
  {
    "id": "kylin",
    "name": "Kylin",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 7070,
    "iconFile": "/icons/database/apache_kylin.svg",
    "supported": true
  },
  {
    "id": "ignite",
    "name": "Apache Ignite",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 10800,
    "iconFile": "/icons/database/apache_ignite.svg",
    "supported": true
  },
  {
    "id": "ignite3",
    "name": "Apache Ignite 3",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 10800,
    "iconFile": "/icons/database/apache_ignite.svg",
    "supported": true
  },
  {
    "id": "sundb",
    "name": "科蓝 SUNDB",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 22000,
    "iconFile": "/icons/database/sundb.svg",
    "supported": true
  },
  {
    "id": "oscar",
    "name": "神通 OSCAR",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 2003,
    "iconFile": "/icons/database/oscar.png",
    "supported": true
  },
  {
    "id": "tdengine",
    "name": "TDengine",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 6041,
    "iconFile": "/icons/database/tdengine.svg",
    "supported": false
  },
  {
    "id": "cnosdb",
    "name": "CnosDB",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 8902,
    "iconFile": "/icons/database/cnosdb.svg",
    "supported": false
  },
  {
    "id": "xugu",
    "name": "虚谷 XuguDB",
    "category": "domestic",
    "driverId": "postgres",
    "defaultPort": 5138,
    "iconFile": "/icons/database/xugu.png",
    "supported": true
  },
  {
    "id": "iotdb",
    "name": "Apache IoTDB",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 6667,
    "iconFile": "/icons/database/iotdb.svg",
    "supported": false
  },
  {
    "id": "etcd",
    "name": "etcd",
    "category": "registry",
    "driverId": "jdbc",
    "defaultPort": 2379,
    "iconFile": "/icons/database/etcd.svg",
    "supported": false
  },
  {
    "id": "zookeeper",
    "name": "Apache ZooKeeper",
    "category": "registry",
    "driverId": "jdbc",
    "defaultPort": 2181,
    "iconFile": "/icons/database/zookeeper.svg",
    "supported": false
  },
  {
    "id": "mq",
    "name": "Apache Pulsar",
    "category": "queue",
    "driverId": "jdbc",
    "defaultPort": 8080,
    "iconFile": "/icons/database/pulsar.svg",
    "supported": false
  },
  {
    "id": "kafka",
    "name": "Apache Kafka",
    "category": "queue",
    "driverId": "jdbc",
    "defaultPort": 9092,
    "iconFile": "/icons/database/kafka.svg",
    "supported": false
  },
  {
    "id": "rocketmq",
    "name": "Apache RocketMQ",
    "category": "queue",
    "driverId": "jdbc",
    "defaultPort": 9876,
    "iconFile": "/icons/database/rocketmq.svg",
    "supported": false
  },
  {
    "id": "rabbitmq",
    "name": "RabbitMQ",
    "category": "queue",
    "driverId": "jdbc",
    "defaultPort": 5672,
    "iconFile": "/icons/database/rabbitmq.svg",
    "supported": false
  },
  {
    "id": "nacos",
    "name": "Nacos",
    "category": "registry",
    "driverId": "jdbc",
    "defaultPort": 8848,
    "iconFile": "/icons/database/nacos.png",
    "supported": false
  },
  {
    "id": "consul",
    "name": "Consul",
    "category": "registry",
    "driverId": "jdbc",
    "defaultPort": 8500,
    "iconFile": "/icons/database/consul.svg",
    "supported": false
  },
  {
    "id": "mqtt",
    "name": "MQTT",
    "category": "queue",
    "driverId": "jdbc",
    "defaultPort": 1883,
    "iconFile": "/icons/database/mqtt.svg",
    "supported": false
  },
  {
    "id": "iris",
    "name": "IRIS",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 1972,
    "iconFile": "/icons/database/iris.svg",
    "supported": true
  },
  {
    "id": "cache",
    "name": "InterSystems Caché",
    "category": "relational",
    "driverId": "jdbc",
    "defaultPort": 1972,
    "iconFile": "/icons/database/iris.svg",
    "supported": true
  },
  {
    "id": "influxdb",
    "name": "InfluxDB",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 8086,
    "iconFile": "/icons/database/influxdb.svg",
    "supported": false
  },
  {
    "id": "influxdb3",
    "name": "InfluxDB 3.x",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 8181,
    "iconFile": "/icons/database/influxdb.svg",
    "supported": false
  },
  {
    "id": "victoriametrics",
    "name": "VictoriaMetrics",
    "category": "timeseries",
    "driverId": "jdbc",
    "defaultPort": 8428,
    "iconFile": "/icons/database/victoriametrics.png",
    "supported": false
  },
  {
    "id": "salesforce",
    "name": "Salesforce",
    "category": "analytics",
    "driverId": "jdbc",
    "defaultPort": 443,
    "iconFile": "/icons/database/salesforce.svg",
    "supported": false
  },
  {
    "id": "custom_mysql",
    "name": "Custom (MySQL)",
    "category": "relational",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/mysql.svg",
    "supported": true
  },
  {
    "id": "dolt",
    "name": "Dolt",
    "category": "relational",
    "driverId": "mysql",
    "defaultPort": 3306,
    "iconFile": "/icons/database/dolt.svg",
    "supported": true
  },
  {
    "id": "custom_postgres",
    "name": "Custom (PostgreSQL)",
    "category": "relational",
    "driverId": "postgres",
    "defaultPort": 5432,
    "iconFile": "/icons/database/postgres.svg",
    "supported": true
  },
  {
    "id": "jdbc",
    "name": "JDBC 通用连接",
    "category": "generic",
    "driverId": "jdbc",
    "defaultPort": "",
    "iconFile": "/icons/database/jdbcx.svg",
    "supported": true
  }
]
