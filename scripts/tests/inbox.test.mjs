import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeConversation,
  normalizeConversations,
  parseTimeLabel,
  rankConversations,
  routeMessage,
  scoreMessage,
  summarizeRoutes
} from '../../src-electron/inbox/model.js'
import { SAMPLE_CONVERSATIONS, SAMPLE_PROFILE, SAMPLE_FEEDBACK } from '../../src-electron/inbox/sample-snapshot.js'

// 用本地时区构造，避免测试机时区影响相对时间判断
const NOW = new Date(2026, 11, 3, 19, 30, 0)
const context = { profile: SAMPLE_PROFILE, feedback: SAMPLE_FEEDBACK, now: NOW }

test('parseTimeLabel 只解析已知格式，不臆测', () => {
  assert.equal(parseTimeLabel('19:07', NOW), new Date(2026, 11, 3, 19, 7, 0).toISOString())
  const dated = new Date(parseTimeLabel('24/12/16', NOW))
  assert.equal(dated.getFullYear(), 2024)
  assert.equal(dated.getMonth(), 11)
  assert.equal(dated.getDate(), 16)
  assert.equal(parseTimeLabel('刚刚', NOW), null)
  assert.equal(parseTimeLabel('', NOW), null)
})

test('normalizeConversation 生成稳定 id 与保留只读字段', () => {
  const a = normalizeConversation({ name: '测试群', last: '甲:在吗', time: '19:07', unread: 3, flags: ['hasAt'] }, { now: NOW })
  assert.equal(a.name, '测试群')
  assert.equal(a.unread, 3)
  assert.deepEqual(a.flags, ['hasAt'])
  assert.equal(a.msgId, a.id)
  assert.equal(normalizeConversation({ name: '测试群', last: '甲:在吗', time: '19:07' }, { now: NOW }).id, a.id)
})

test('normalizeConversations 按 msgId 去重', () => {
  const rows = normalizeConversations([{ name: 'A', last: 'x', time: '19:00' }, { name: 'A', last: 'x', time: '19:00' }], { now: NOW })
  assert.equal(rows.length, 1)
})

test('scoreMessage 各信号按画像与反馈加权', () => {
  const item = normalizeConversation({ name: '云平台申请单问题群', last: '将刁玉辉 设置为管理员', time: '19:00', unread: 2, flags: ['hasAt'] }, { now: NOW })
  const { score, reasons } = scoreMessage(item, context)
  assert.equal(score, 105)
  assert.ok(reasons.includes('@我'))
  assert.ok(reasons.includes('重要群'))
  assert.ok(reasons.includes('重要人'))
  assert.ok(reasons.includes('关键词'))
})

test('scoreMessage 免打扰与历史忽略压低分数，且不为负', () => {
  const item = normalizeConversation({ name: '考勤提醒', last: '快下班了，别忘记打卡', time: '17:30', unread: 9 }, { now: NOW })
  const { score, reasons } = scoreMessage(item, context)
  assert.equal(score, 0)
  assert.ok(reasons.includes('免打扰'))
  assert.ok(reasons.includes('历史忽略'))
})

test('routeMessage 三档分流且免打扰时段不弹通知', () => {
  const workHour = new Date(2026, 11, 3, 11, 0, 0).toISOString()
  const quietHour = new Date(2026, 11, 3, 12, 30, 0).toISOString()
  assert.equal(routeMessage({ score: 105 }, { ...context, freshAt: workHour }), 'push')
  assert.equal(routeMessage({ score: 105 }, { ...context, freshAt: quietHour }), 'review')
  assert.equal(routeMessage({ score: 30 }, context), 'review')
  assert.equal(routeMessage({ score: 10 }, context), 'digest')
})

test('真实快照 14 条会话分流结果与原型一致', () => {
  const ranked = rankConversations(SAMPLE_CONVERSATIONS, context)
  const stats = summarizeRoutes(ranked)
  assert.equal(stats.total, 14)
  assert.equal(stats.push, 2)
  assert.equal(ranked[0].name, '云平台申请单问题群')
  assert.equal(ranked[0].score, 105)
  assert.equal(ranked[1].name, '数智营销一体化平台开发群')
  assert.equal(ranked[1].score, 88)
  assert.equal(stats.noiseReduction, 86)
})

test('分流后的每条消息都带理由，且排序单调', () => {
  const ranked = rankConversations(SAMPLE_CONVERSATIONS, context)
  for (let i = 1; i < ranked.length; i += 1) {
    assert.ok(ranked[i - 1].score >= ranked[i].score)
  }
  for (const item of ranked) assert.ok(Array.isArray(item.reasons))
  assert.ok(ranked.every((i) => ['push', 'review', 'digest'].includes(i.route)))
})
