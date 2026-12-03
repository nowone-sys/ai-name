const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.OPENAI_MODEL || 'glm-4.5-flash';
const API_URL = process.env.AI_API_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

const DIMENSIONS = ['音韵美感', '寓意内涵', '字形结构', '独特性', '文化底蕴'];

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

// AI 不可用时的本地规则评分，保证系统始终可用
function localScore(name) {
  const len = name.length;
  const unique = new Set(Array.from(name)).size;
  const repeat = len - unique;
  let base = len === 2 ? 86 : len === 3 ? 88 : 76;
  base -= repeat * 6;
  const total = clamp(base);
  const offsets = [2, 0, -1, repeat > 0 ? -4 : 2, 1];
  return {
    name,
    total,
    level: levelOf(total),
    dimensions: DIMENSIONS.map((dim, i) => ({
      name: dim,
      score: clamp(total + offsets[i]),
      comment: '本地规则评估：' + dim + '表现' + (total + offsets[i] >= 85 ? '较好' : '一般') + '。'
    })),
    highlights: ['名字共 ' + len + ' 个字，结构' + (repeat ? '有重复用字' : '简洁清晰')],
    suggestions: ['建议结合生辰八字与家族字辈进一步核对', '可多读几遍，确认声调顺口、无明显谐音'],
    summary: 'AI 服务暂不可用，当前为本地规则评分，仅供参考。',
    source: 'local'
  };
}

function normalizeResult(raw, name) {
  if (!raw || typeof raw !== 'object') return null;
  const dims = Array.isArray(raw.dimensions) ? raw.dimensions : [];
  if (dims.length < 3) return null;
  const total = clamp(raw.total);
  return {
    name,
    total,
    level: levelOf(total),
    dimensions: DIMENSIONS.map((dim, i) => {
      const found = dims.find(d => String(d.name || '').includes(dim.slice(0, 2))) || dims[i] || {};
      return {
        name: dim,
        score: clamp(found.score !== undefined ? found.score : total),
        comment: String(found.comment || '暂无点评').slice(0, 120)
      };
    }),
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

  const prompt = `请对中文名字「${name}」做姓名学评分。
从以下 5 个维度分别打分（0-100 整数）并给出简短点评：
1. 音韵美感（声调起伏、读起来是否顺口、有无拗口或不良谐音）
2. 寓意内涵（字义是否美好、积极、贴合期待）
3. 字形结构（笔画繁简、书写是否平衡美观）
4. 独特性（重名率与辨识度）
5. 文化底蕴（是否有诗词典故、文化出处）

并给出综合总分 total（0-100 整数，需与各维度大致匹配）、2-4 条优点 highlights、2-4 条改进建议 suggestions、一段 80 字以内的总结 summary。

严格返回如下 JSON，不要任何 markdown 代码块或多余文字：
{
  "name": "${name}",
  "total": 88,
  "dimensions": [
    { "name": "音韵美感", "score": 90, "comment": "点评" },
    { "name": "寓意内涵", "score": 88, "comment": "点评" },
    { "name": "字形结构", "score": 85, "comment": "点评" },
    { "name": "独特性", "score": 82, "comment": "点评" },
    { "name": "文化底蕴", "score": 92, "comment": "点评" }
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
          { role: 'system', content: '你是一位精通音韵学、文字学与中国传统姓名学的起名与评名专家，评分客观、专业、有建设性。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.3,
        max_tokens: 1500,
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
