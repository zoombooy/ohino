/**
 * 验证用只读快照：转录自 2026-12-03 内部沟通软件（E-Mobile）左侧会话列表截图。
 * 仅包含界面上可见的元数据，不含消息正文、不含任何发送动作。
 * 真实接入时由采集适配器提供同结构数据，这份快照只用于端到端验证打分与 UI。
 */
export const SAMPLE_CONVERSATIONS = [
  { name: '电力营销产品二部', last: '高薇:五楼大厅天花板有掉落风险，大家路...', time: '17:17', unread: 0, flags: [] },
  { name: '电力营销产品二部-陀螺', last: '高薇:五楼大厅天花板有掉落风险，大家路...', time: '17:17', unread: 0, flags: [] },
  { name: '24年部门级研发项目', last: '谢健伟:最新的研发费用使用情况', time: '24/12/16', unread: 0, flags: [] },
  { name: '数智营销一体化平台开发群', last: '19:07', time: '19:07', unread: 51, flags: ['hasAt'] },
  { name: '新文档阅读提醒', last: '您有新的待阅文档(通知公告): 关于2026...', time: '19:03', unread: 0, flags: [] },
  { name: '云平台申请单问题群', last: '[2条新消息 将刁玉辉 设置为管理员]', time: '19:00', unread: 2, flags: ['hasAt'] },
  { name: '自定义提醒', last: '【在等待您的通知】', time: '17:52', unread: 5, flags: [] },
  { name: '服务群-AI工具链', last: '[4条 王杜科: 不客气]', time: '17:49', unread: 4, flags: ['hasAt'] },
  { name: '考勤提醒', last: '快下班了，别忘记打卡', time: '17:30', unread: 9, flags: [] },
  { name: '电力营销一家人2026', last: '[1条 张婉婷:[图片]]', time: '17:29', unread: 1, flags: ['hasAt'] },
  { name: '陈德滨', last: '[已读] 张博艺: 好看', time: '17:23', unread: 0, flags: [] },
  { name: '营销AI交付工作组', last: '荆喆: ok', time: '16:56', unread: 0, flags: [] },
  { name: '每日发布通知', last: '[7条 张红扬:集成2.0同步完毕，可以...]', time: '15:26', unread: 7, flags: [] },
  { name: '数字化研发平台服务群', last: '张博艺 在吗？在看下这单的校验', time: '15:11', unread: 0, flags: [] }
]

/** 冷启动示例画像：来自验证原型，用户可在 UI 中随意修改。 */
export const SAMPLE_PROFILE = {
  importantPeople: ['张红扬', '王杜科', '刁玉辉'],
  importantGroups: ['数智营销一体化平台开发群', '营销AI交付工作组', '云平台申请单问题群'],
  keywords: ['待阅', '通知公告', '管理员', '风险', '同步完毕', '校验'],
  mutedChats: ['考勤提醒', '电力营销一家人2026'],
  quietHours: [{ start: 12, end: 13 }]
}

export const SAMPLE_FEEDBACK = {
  ignoredChats: ['考勤提醒', '电力营销一家人2026', '服务群-AI工具链'],
  openedChats: ['新文档阅读提醒', '数智营销一体化平台开发群'],
  laterChats: []
}
