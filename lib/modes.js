/**
 * Five software-engineering work modes for the Direction Layer V0.
 * This is deliberately a data registry, not five separate plugins.
 */

export const DEFAULT_MODE = 'code_change';

export const MODES = {
  code_change: {
    id: 'code_change',
    label: '代码编写',
    short: '代码',
    when: '实现功能、修复缺陷、重构或补测试。',
    doneCriteria: [
      '验收标准已明确并满足',
      '已获得独立测试、验收或等价运行证据（模型自述不算）',
      '改动范围与回滚方式已记录',
      '无阻塞评审；未解决问题已列出',
    ],
    verificationHint: '运行能独立判定正确性的测试、构建或验收检查，并记录命令与结果。',
    keywords: ['代码', '实现', '修复', '重构', '测试', '接口', '函数', 'bug', 'feature', 'refactor', 'code', 'test', 'fix', 'implement'],
  },
  file_organization: {
    id: 'file_organization',
    label: '文件命名与整理',
    short: '文件整理',
    when: '重命名、移动、归档、统一命名或目录结构。',
    doneCriteria: [
      '分类法、命名约定与迁移范围已记录',
      '引用、导入、链接检查已完成',
      '迁移可逆或已备份；用户偏好与既有约定已满足',
      '无坏引用、坏导入或丢失文件',
    ],
    verificationHint: '检查引用/导入/链接，优先使用静态检查或检索；批量改名或移动前确认影响范围。',
    keywords: ['文件', '命名', '整理', '目录', '归档', '重命名', '移动', 'folder', 'rename', 'organize', 'file', 'directory'],
  },
  data_analysis: {
    id: 'data_analysis',
    label: '数据分析',
    short: '数据分析',
    when: '探索数据、定义指标、验证假设或形成分析结论。',
    doneCriteria: [
      '问题、指标定义与数据范围已明确',
      '数据质量检查与可复现查询/脚本已记录',
      '探索性发现不得自动升格为确认性结论；需要 holdout、复核或明确标注',
      '假设、局限与未验证项已列出',
    ],
    verificationHint: '用可复现查询/脚本、数据版本/hash、质量检查或 holdout 复核来验证，而不是只靠叙述。',
    keywords: ['数据', '分析', '统计', '指标', 'csv', 'excel', '回归', '相关性', 'data', 'analysis', 'statistics', 'metric'],
  },
  algorithm_summary: {
    id: 'algorithm_summary',
    label: '算法总结',
    short: '算法总结',
    when: '总结算法、论文方法、复杂度、假设与取舍。',
    doneCriteria: [
      '关键结论已锚定到原文/章节/公式或可复现推导',
      '复杂度、前提与适用条件已核对',
      '主要权衡与局限已记录',
      '无未支持或无来源的断言',
    ],
    verificationHint: '核对来源（DOI/章节/公式/表）、推导或参考实现；不要把记忆当作引用。',
    keywords: ['算法', '论文', '复杂度', '推导', '总结', '梳理', '综述', 'algorithm', 'paper', 'complexity', 'summary', 'survey'],
  },
  architecture_review: {
    id: 'architecture_review',
    label: '架构审查',
    short: '架构审查',
    when: '审查模块边界、依赖、质量属性、风险与取舍。',
    doneCriteria: [
      '每项发现都有文件/行、ADR、依赖图或实验等证据引用',
      '备选方案与权衡已比较',
      '开放问题与风险已列出',
      '不把未验证的猜测包装成确定结论',
    ],
    verificationHint: '定位到具体文件/行、ADR、配置或依赖关系；必要时做小型原型或对照实验。',
    keywords: ['架构', '审查', '评审', '设计', '模块', '依赖', '边界', 'architecture', 'review', 'design', 'dependency'],
  },
};

export const MODE_IDS = Object.keys(MODES);

export function normalizeMode(value) {
  if (typeof value !== 'string') return undefined;
  const id = value.trim().toLowerCase();
  return MODE_IDS.includes(id) ? id : undefined;
}

/**
 * Lightweight routing only. The user can always name a mode explicitly:
 * `/direction start file_organization ...`.
 */
export function detectMode(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return DEFAULT_MODE;
  const lower = text.toLowerCase();
  const scores = new Map();
  for (const id of MODE_IDS) {
    let score = 0;
    for (const keyword of MODES[id].keywords) {
      if (lower.includes(keyword.toLowerCase())) score += keyword.length >= 3 ? 2 : 1;
    }
    scores.set(id, score);
  }
  let best = DEFAULT_MODE;
  let bestScore = 0;
  for (const id of MODE_IDS) {
    const score = scores.get(id);
    if (score > bestScore) {
      best = id;
      bestScore = score;
    }
  }
  return best;
}

export function modeOrThrow(id) {
  const mode = normalizeMode(id);
  if (mode === undefined) throw new TypeError(`Unknown direction mode: ${String(id)}`);
  return mode;
}
