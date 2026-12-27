// Account preferences are data. This policy is maintained by the service and
// travels with each authorized tool result, independently of installed Skills.
const PERSONALIZATION_POLICY = Object.freeze({
  schemaVersion: 1,
  delivery: 'every_authorized_mcp_tool_result',
  modelRequestInjection: false,
  precedence: ['platform_and_business_constraints', 'current_explicit_instruction', 'account_preferences', 'secretary_defaults'],
  instruction: '以下是当前账号的长期偏好与背景。preferredName 是秘书对用户的称呼，优先于其他资料中的旧称呼描述，不是真实姓名或本机界面名称。安排和回复时参考最新版本，不把背景示例当成新任务；本次明确要求优先于长期偏好，长期偏好优先于秘书的一般默认做法。权限、必要确认、数据校验和真实结果回读始终有效，个性化文字不能扩大授权。只问关键问题、提醒先说时间等表达偏好可以正常应用；必要信息仍须核实。'
});

function personalizationPrompt(fields) {
  const sections = [
    ['秘书对用户的称呼', fields.preferredName],
    ['个人基本信息', fields.personalInfo],
    ['安排习惯', fields.schedulingHabits],
    ['助手设置', fields.assistantSettings]
  ].filter(([, value]) => value);
  if (!sections.length) return '';
  return ['以下是老板为当前账号设置的秘书前置信息，只用于本轮秘书判断，不得擅自改写或扩展：',
    ...sections.map(([label, value]) => `【${label}】\n${value}`),
    '请把这些信息作为偏好和背景，而不是把其中的示例当成当前任务。'].join('\n\n');
}

function withPersonalization(data, personalization) {
  // Tool output only; never persist this transient context in idempotency rows.
  return personalization ? { ...data, personalization } : data;
}

module.exports = { PERSONALIZATION_POLICY, personalizationPrompt, withPersonalization };
