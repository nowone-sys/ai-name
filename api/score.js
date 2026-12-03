const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.OPENAI_MODEL || 'glm-4.5-flash';
const API_URL = process.env.AI_API_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

const DIMENSIONS = ['音韵美感', '寓意内涵', '字形结构', '独特性', '文化底蕴'];

export const config = { maxDuration: 60 };

function clamp(n) {
  n = Math.round(Number(n));
  if (!Number.isFinite(n)) return 70;
  return Math.max(0, Math.min(100, n));
}

function levelOf(total) {
  if (total >= 90) return '上佳';
  if (total >= 80) return '优良';
  if (total >= 70) return '良好';
  if (total >= 60) return '及格';
  return '待提升';
}

// AI 不可用时的本地规则评分（按名字产生稳定但不同的分数）
function localScore(name) {
  const len = name.length;
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) % 97;
  const repeat = len - new Set(Array.from(name)).size;
  let total = (len === 2 ? 84 : len === 3 ? 86 : 78) + (hash % 9) - 4 - repeat * 5;
  total = clamp(total);
  const offsets = [2, 0, -1, repeat > 0 ? -4 : 2, 1];
  const dims = DIMENSIONS.map((dim, i) => ({
    name: dim,
    score: clamp(total + offsets[i] + ((hash >> i) % 3) - 1),
    comment: '本地规则评估：' + dim + '表现' + (total >= 80 ? '较好' : '一般') + '。'
  }));
  total = Math.round(dims.reduce((s, d) => s + d.score, 0) / dims.length);
  return {
    name,
    total,
    level: levelOf(total),
    dimensions: dims,
    highlights: ['名字共 ' + len + ' 个字，结构' + (repeat ? '有重复用字' : '简洁清晰')],
    suggestions: ['建议结合生辰八字与家族字辈进一步核对', '可多读几遍，确认声调顺口、无明显谐音'],
    summary: 'AI 服务暂不可用，当前为本地规则评分，仅供参考。',
    source: 'local'
  };
}

function normalizeResult(raw, name) {
  if (!raw || typeof raw !== 'object') return null;
  const rawDims = Array.isArray(raw.dimensions) ? raw.dimensions : [];
  if (rawDims.length < 3) return null;

  const dims = DIMENSIONS.map((dim, i) => {
    const found = rawDims.find(d => String((d && d.name) || '').includes(dim.slice(0, 2))) || rawDims[i] || {};
    return {
      name: dim,
      score: clamp(found.score),
      comment: String(found.comment || '暂无点评').slice(0, 120)
    };
  });

  // 总分统一取五维平均分，避免模型照抄示例数字
  const total = Math.round(dims.reduce((s, d) => s + d.score, 0) / dims.length);

  return {
    name,
    total,
    level: levelOf(total),
    dimensions: dims,
    highlights: Array.isArray(raw.highlights) ? raw.highlights.slice(0, 4).map(String) : [],
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions.slice(0, 4).map(String) : [],
    summary: String(raw.summary || '').slice(0, 200),
    source: 'ai'
  };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ error: '请输入要评分的名字' });
  if (name.length < 1 || name.length > 6 || /\s/.test(name)) {
    return res.status(400).json({ error: '名字长度需为 1-6 个字符，且不能包含空格' });
  }

  if (!OPENAI_API_KEY) {
    return res.status(200).json(localScore(name));
  }

  const prompt = `请对中文名字「${name}」做专业姓名学评分。

评分维度（每项 60-98 分，必须是整数，且各项要有真实差异，禁止完全相同）：
1. 音韵美感：声调起伏、是否顺口、有无拗口或不良谐音
2. 寓意内涵：字义是否美好积极、是否贴合名字整体
3. 字形结构：笔画繁简、书写是否平衡美观
4. 独特性：重名率与辨识度
5. 文化底蕴：是否有诗词典故或文化出处

评分必须根据这个名字的实际用字和读音分析，不同名字要得到不同分数。total 请取五个维度分数的平均值（四舍五入），不要套用任何固定数字。

另外给出 2-4 条优点 highlights、2-4 条改进建议 suggestions、一段 80 字以内总结 summary。

严格返回以下结构的 JSON，不要 markdown 代码块或多余文字：
{
  "name": "名字",
  "total": 综合总分,
  "dimensions": [
    { "name": "音韵美感", "score": 分数, "comment": "具体点评" },
    { "name": "寓意内涵", "score": 分数, "comment": "具体点评" },
    { "name": "字形结构", "score": 分数, "comment": "具体点评" },
    { "name": "独特性", "score": 分数, "comment": "具体点评" },
    { "name": "文化底蕴", "score": 分数, "comment": "具体点评" }
  ],
  "highlights": ["优点"],
  "suggestions": ["建议"],
  "summary": "总结"
}`;

  try {
    const aiResponse = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: '你是一位精通音韵学、文字学与中国传统姓名学的起名与评名专家。评分客观、专业、有依据，不同名字必须给出不同分数。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.5,
        max_tokens: 900,
        stream: false,
        thinking: { type: 'disabled' }
      })
    });

    if (!aiResponse.ok) {
      const errText = await aiResponse.text();
      console.error('AI 评分失败:', errText);
      return res.status(200).json(localScore(name));
    }

    const data = await aiResponse.json();
    const content = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';

    const jsonMatch = String(content).match(/\{[\s\S]*\}/);
    const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
    const result = normalizeResult(parsed, name);
    if (!result) return res.status(200).json(localScore(name));

    return res.status(200).json(result);
  } catch (e) {
    console.error('评分异常:', e);
    return res.status(200).json(localScore(name));
  }
}
