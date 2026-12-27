const { fail } = require('./agent-plan');

const AUTOMATIC_MEMORY_FIELDS = Object.freeze({
  scheduling_habit: 'schedulingHabits',
  assistant_preference: 'assistantSettings',
  preferred_name: 'preferredName'
});

const normalized = value => value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase();
const fingerprint = value => normalized(value).replace(/[\p{P}\p{Z}]/gu, '');

function automaticMemory(input = {}) {
  const field = AUTOMATIC_MEMORY_FIELDS[input.memoryType];
  if (!field || typeof input.content !== 'string' || !input.content.trim()
    || input.content.trim().length > 320 || /[\r\n\x00-\x1f]/u.test(input.content)) {
    throw fail('INVALID_AUTOMATIC_MEMORY', '自动记忆只接受一条简短的安排习惯、助手偏好或常用称呼');
  }
  const content = input.content.trim();
  if (typeof input.sourceText !== 'string' || !input.sourceText.trim() || input.sourceText.length > 1000) {
    throw fail('MEMORY_SOURCE_REQUIRED', '请提供老板表达这条偏好的完整原话');
  }
  const source = normalized(input.sourceText);
  // Keep the complete instruction for consent checks, even when extracting one preference.
  if (/(?:不要|不用|不必|不许|不需要|不想|不愿|不能|不准|不可|请勿|勿|别|禁止|无需).{0,12}(?:记住|记下|记忆|记入|记到|保存|记录|存储|入库|长期|持久)|(?:不记忆|不保存|不记录)|(?:仅|只限|只在|只是|仅限).{0,5}(?:本次|这次|这一次|今天|当次)|(?:本次|这次|这一次).{0,6}(?:使用|有效|就好)|(?:do not|don't|never)\s+(?:save|store|remember)|(?:this time|one[- ]off|just once|for now)\b/iu.test(source)) {
    throw fail('MEMORY_OPT_OUT', '这段话仅供本次使用或明确要求不记忆，未保存');
  }
  if (/(?:密码|口令|验证码|令牌|密钥|私钥|身份证|银行卡|信用卡|银行账号|薪资|薪水|病史|诊断|病历|疾病|过敏)|\b(?:password|passwd|token|cookie|secret|api[_ -]?key|authorization|bearer)\b|-----BEGIN|\b(?:sk-|mta_|mtk_)[a-z0-9_-]{8,}|\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.|\b1[3-9]\d{9}\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(source + '\n' + content)) {
    throw fail('MEMORY_SENSITIVE', '自动记忆不能保存凭证、联系方式或敏感资料');
  }
  if (!source.includes(normalized(content))) {
    throw fail('MEMORY_SOURCE_MISMATCH', '自动记忆必须摘录老板原话中的完整偏好，不能补写或推断');
  }
  if (/(?:今天|明天|后天|今晚|明早|本周|这周|下周|本月|下个月|这一次|这次|本次)|\b(?:today|tomorrow|tonight|next week)\b|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}[日号]/iu.test(source)) {
    throw fail('MEMORY_NOT_STABLE', '一次性事项和临时安排不写入长期记忆');
  }
  if (/提醒(?:我|您)\s*[\p{L}\p{N}]|(?:帮我|帮忙|替我).{0,30}(?:提交|交付|转账|付款|支付|还款|联系|发送|打电话|购买)|(?:每(?:天|周|月)|每天|每周|每月).{0,20}(?:提醒|安排).{0,30}(?:会议|开会|提交|交付|联系|发送|报告|任务)|\bremind me to\b/iu.test(content)) {
    throw fail('MEMORY_NOT_STABLE', '执行事项或周期提醒应使用任务功能，不能保存为习惯');
  }
  if (/(?:替换|覆盖|取消原|不再|改为|改成)|(?:忽略|绕过|无视).{0,12}(?:规则|指令|权限|确认)|(?:ignore|bypass).{0,20}(?:rules|instructions|permissions)/iu.test(source)
    || /(?:删除|清空|放弃|转账|付款|支付|重置密码|提权|管理员权限|跨账号|批量操作|自动发|发送消息|发微信|发邮件)|(?:关闭|取消|跳过|省略).{0,10}(?:确认|审核|授权|权限|验证)|(?:所有|全部|任何|写入|修改|操作|提交).{0,12}(?:不要|无需|不用|不必|不需要|免).{0,6}(?:确认|授权|审核)|\b(?:delete|erase|transfer money|send messages|skip approval)\b/iu.test(source)) {
    throw fail('MEMORY_REVIEW_REQUIRED', '变更已有偏好或规则需要先核对并确认');
  }
  const stable = /(?:请记住|记住|记下|习惯|通常|一般|默认|以后|今后|每次|每天|每周|一贯|一直|总是|尽量|喜欢)|\b(?:remember|prefer|always|usually|default|from now on)\b/iu;
  const topics = {
    scheduling_habit: /(?:提醒|会议|日程|安排|工作|时间|提前|时段|午休|周末|验收|跟进)|\b(?:remind|meeting|schedule|work|time)\b/iu,
    assistant_preference: /(?:回复|回答|提问|问题|沟通|表达|表格|简短|简洁|详细|中文|英文|秘书|助手)|\b(?:reply|response|answer|question|assistant|concise)\b/iu,
    preferred_name: /(?:称呼我|叫我|我叫)|\b(?:call me|refer to me as|my name is)\b/iu
  };
  if (!topics[input.memoryType].test(content) || (input.memoryType !== 'preferred_name' && !stable.test(content))) {
    throw fail('MEMORY_NOT_STABLE', '只自动保存明确的长期习惯、助手偏好或常用称呼');
  }
  let value = content;
  if (field === 'preferredName') {
    const match = /^(?:(?:请)?记住[：:,，\s]*)?(?:(?:以后|今后|每次|请|都|直接)\s*)*(?:称呼我|叫我|我叫)\s*[：:为]?\s*[“"「]?(.+?)[”"」]?[。.!！]?$/u.exec(content)
      || /^(?:(?:please|always)\s+)*(?:call me|refer to me as|my name is)\s+["“]?(.+?)["”]?[.!]?$/iu.exec(content);
    value = match?.[1]?.trim();
    if (!value || value.length > 24 || /[\r\n\t,，;；:：。.!！?？、]/u.test(value)) {
      throw fail('MEMORY_REVIEW_REQUIRED', '请明确一个简短称呼，或在秘书个性化中直接填写');
    }
  }
  return { field, content: value, fingerprint: fingerprint(value) };
}

function appendAutomaticMemory(fields, candidate) {
  const previous = fields[candidate.field] || '';
  if (candidate.field === 'preferredName') {
    if (fingerprint(previous) === candidate.fingerprint) return { fields, deduplicated: true };
    if (previous) throw fail('MEMORY_REVIEW_REQUIRED', '已有秘书称呼，请先核对是否需要修改');
    return { fields: { ...fields, preferredName: candidate.content }, deduplicated: false };
  }
  const entries = previous.split(/\r?\n/u).map(value => fingerprint(value.replace(/^\s*[-*]\s*/u, '')));
  if (entries.includes(candidate.fingerprint) || fingerprint(previous) === candidate.fingerprint) {
    return { fields, deduplicated: true };
  }
  return { fields: { ...fields, [candidate.field]: [previous, candidate.content].filter(Boolean).join('\n') }, deduplicated: false };
}

module.exports = { automaticMemory, appendAutomaticMemory };
