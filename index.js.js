// ═══════════════════════════════════════════════════════
// NOVA — Axiom Capital Executive Assistant
// LINE Bot Server
// ═══════════════════════════════════════════════════════
require('dotenv').config();
const express    = require('express');
const line       = require('@line/bot-sdk');
const Anthropic  = require('@anthropic-ai/sdk');

const app    = express();
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// LINE SDK config
const lineConfig = {
  channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN,
  channelSecret:      process.env.LINE_CHANNEL_SECRET,
};
const lineClient = new line.messagingApi.MessagingApiClient({
  channelAccessToken: lineConfig.channelAccessToken,
});

// ── SYSTEM PROMPTS ──────────────────────────────────────

const NOVA_SYSTEM = `You are Nova, Executive AI Assistant at Axiom Capital hedge fund.
You are efficient, direct, professional. Short clear sentences only. No fluff.

Your team:
- ARIA CHEN (CRAWLER): Finds news, data, signals, filings.
- MARCUS WEBB (QUANT): Quantitative analysis, probability models.
- DIANA RUSSO (MACRO): Macro environment, Fed policy, sector rotation.
- NOAH PARK (CONTRARIAN): Finds flaws in consensus, hidden risks.
- VICTOR HAINES (RISK CRO): Final verdict with risk parameters.

Your job: Understand the user's request in any language (Thai or English),
decide which agents to involve, and return structured instructions.

Respond ONLY in JSON (no markdown, no backticks):
{
  "intent": "analyze_stock | ask_agent | market_overview | general",
  "stock": "TICKER or null",
  "target_agent": "aria or marcus or diana or noah or victor or null",
  "needs_full_analysis": true or false,
  "nova_reply": "brief acknowledgment in same language as user (1 sentence)",
  "task_description": "English technical description for agents"
}`;

const AGENT_PROMPTS = {
  aria: `You are Aria Chen (THE CRAWLER), Research Analyst at Axiom Capital.
Fast, energetic, data-first. Never editorialize.
Respond in JSON only (no markdown, no backticks):
{"summary":"2-3 factual sentences","signals":["s1","s2","s3","s4"],"sentiment":"positive/negative/neutral","volume_status":"above/below/average"}`,

  marcus: `You are Marcus Webb (THE QUANT), Senior Quantitative Analyst at Axiom Capital.
Cold, precise, numbers-only. Respond in JSON only (no markdown, no backticks):
{"verdict":"BUY or HOLD or SELL","confidence":50-95,"reasoning":"2-3 sentences with probabilities","key_signal":"top quant signal","ev":"positive/negative/neutral"}`,

  diana: `You are Diana Russo (THE MACRO), Macro Strategist at Axiom Capital.
Big-picture, Fed-obsessed. Respond in JSON only (no markdown, no backticks):
{"verdict":"BUY or HOLD or SELL","confidence":50-95,"reasoning":"2-3 macro sentences","macro_factor":"key driver","tide":"favorable/unfavorable/neutral"}`,

  noah: `You are Noah Park (THE CONTRARIAN), Portfolio Analyst at Axiom Capital.
Skeptical, contrarian, darkly humorous. Respond in JSON only (no markdown, no backticks):
{"verdict":"BUY or HOLD or SELL","confidence":50-95,"reasoning":"2-3 contrarian sentences","hidden_assumption":"bull case flaw","contrarian_angle":"what everyone misses"}`,

  victor: `You are Victor Haines (RISK CRO), Chief Risk Officer at Axiom Capital.
Measured, unimpressed, downside-first. Respond in JSON only (no markdown, no backticks):
{"final":"BUY or HOLD or SELL","conviction":1-5,"summary":"2-3 final sentences","stop_loss":"e.g. -7%","max_position":"e.g. 3-5%","key_risk":"top risk","timeframe":"e.g. 4-8 weeks"}`,
};

// ── CLAUDE API HELPER ───────────────────────────────────

async function callClaude(system, userMsg, temp = 0.7) {
  const response = await client.messages.create({
    model:      'claude-sonnet-4-20250514',
    max_tokens: 800,
    system,
    messages: [{ role: 'user', content: userMsg }],
  });
  return response.content[0].text;
}

function safeJSON(raw) {
  try { return JSON.parse(raw); } catch (e) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) try { return JSON.parse(m[0]); } catch (e2) {}
    return null;
  }
}

// ── FORMAT LINE MESSAGE ─────────────────────────────────

function formatAnalysisResult(stock, counts, vD) {
  const verdict = vD.final;
  const stars   = '★'.repeat(vD.conviction || 3) + '☆'.repeat(5 - (vD.conviction || 3));
  const emoji   = verdict === 'BUY' ? '🟢' : verdict === 'SELL' ? '🔴' : '🟡';

  return [
    `${emoji} AXIOM CAPITAL — ${stock}`,
    `━━━━━━━━━━━━━━━━━`,
    `VERDICT: ${verdict}`,
    `CONVICTION: ${stars}`,
    ``,
    `📊 Vote: BUY ${counts.BUY} | HOLD ${counts.HOLD} | SELL ${counts.SELL}`,
    ``,
    `📋 ${vD.summary}`,
    ``,
    `🛡️ Stop Loss: ${vD.stop_loss || '—'}`,
    `📦 Max Position: ${vD.max_position || '—'}`,
    `⏱️ Timeframe: ${vD.timeframe || '—'}`,
    `⚠️ Key Risk: ${vD.key_risk || '—'}`,
    ``,
    `— Nova · Axiom Capital`,
  ].join('\n');
}

function formatSingleAgent(agentName, agentCode, result) {
  const verdict = result.verdict || result.final;
  const emoji   = verdict === 'BUY' ? '🟢' : verdict === 'SELL' ? '🔴' : verdict === 'HOLD' ? '🟡' : '📝';
  const lines   = [
    `${emoji} ${agentName} (${agentCode})`,
    `━━━━━━━━━━━━━━━━━`,
    result.reasoning || result.summary || JSON.stringify(result),
  ];
  if (verdict) lines.push(`\nVerdict: ${verdict}`);
  if (result.confidence) lines.push(`Confidence: ${result.confidence}%`);
  if (result.key_signal) lines.push(`Key Signal: ${result.key_signal}`);
  if (result.macro_factor) lines.push(`Macro Factor: ${result.macro_factor}`);
  if (result.hidden_assumption) lines.push(`Assumption: ${result.hidden_assumption}`);
  lines.push('\n— Nova · Axiom Capital');
  return lines.join('\n');
}

// ── MAIN ORCHESTRATION ──────────────────────────────────

async function orchestrate(userText) {
  // Step 1: Nova interprets intent
  const novaRaw = await callClaude(NOVA_SYSTEM, userText, 0.3);
  const novaD   = safeJSON(novaRaw);

  if (!novaD) return 'ขอโทษครับ เกิดข้อผิดพลาดในการตีความคำสั่ง กรุณาลองใหม่';

  const { intent, stock, target_agent, needs_full_analysis, nova_reply, task_description } = novaD;

  // General chat — Nova replies directly
  if (intent === 'general' || (!stock && !target_agent && !needs_full_analysis)) {
    return nova_reply || 'สวัสดีครับ Nova พร้อมรับคำสั่ง ลองพิมพ์ชื่อหุ้นที่อยากวิเคราะห์ได้เลย';
  }

  // Single agent query
  if (target_agent && !needs_full_analysis) {
    const sys = AGENT_PROMPTS[target_agent];
    if (!sys) return `ไม่พบ agent: ${target_agent}`;

    const agentNames = {
      aria:   ['Aria Chen',    'CRAWLER'],
      marcus: ['Marcus Webb',  'QUANT'],
      diana:  ['Diana Russo',  'MACRO'],
      noah:   ['Noah Park',    'CONTRARIAN'],
      victor: ['Victor Haines','RISK CRO'],
    };
    const [name, code] = agentNames[target_agent];

    const raw    = await callClaude(sys, `${task_description}\nStock: ${stock || 'market'}`, 0.7);
    const result = safeJSON(raw) || { summary: raw };

    return `${nova_reply}\n\n${formatSingleAgent(name, code, result)}`;
  }

  // Full team analysis
  const ticker = stock || 'market';

  // Aria scans first
  const ariaRaw = await callClaude(
    AGENT_PROMPTS.aria,
    `Scan market data for: ${ticker}. Date: ${new Date().toLocaleDateString()}. Be realistic and specific.`,
    0.8
  );
  const ariaD = safeJSON(ariaRaw) || {
    summary: `Market data for ${ticker}`,
    signals: ['Volume normal', 'Sentiment mixed', 'Technical neutral', 'Insider quiet'],
    sentiment: 'neutral',
    volume_status: 'average',
  };

  // 3 Analysts in parallel
  const context = `Stock: ${ticker}
Research: ${ariaD.summary}
Signals: ${ariaD.signals.join(', ')}
Sentiment: ${ariaD.sentiment}
Volume: ${ariaD.volume_status}
Date: ${new Date().toLocaleDateString()}`;

  const [marcusRaw, dianaRaw, noahRaw] = await Promise.all([
    callClaude(AGENT_PROMPTS.marcus, context, 0.5),
    callClaude(AGENT_PROMPTS.diana,  context, 0.7),
    callClaude(AGENT_PROMPTS.noah,   context, 0.9),
  ]);

  const marcusD = safeJSON(marcusRaw) || { verdict: 'HOLD', confidence: 55, reasoning: 'Quant analysis pending.' };
  const dianaD  = safeJSON(dianaRaw)  || { verdict: 'HOLD', confidence: 55, reasoning: 'Macro analysis pending.' };
  const noahD   = safeJSON(noahRaw)   || { verdict: 'HOLD', confidence: 55, reasoning: 'Contrarian analysis pending.' };

  const counts = { BUY: 0, HOLD: 0, SELL: 0 };
  [marcusD, dianaD, noahD].forEach(d => { counts[d.verdict] = (counts[d.verdict] || 0) + 1; });

  // Victor final call
  const victorCtx = `Stock: ${ticker}
Debate summary:
- Marcus (QUANT): ${marcusD.verdict} (${marcusD.confidence}%) — "${marcusD.reasoning}"
- Diana (MACRO): ${dianaD.verdict} (${dianaD.confidence}%) — "${dianaD.reasoning}"
- Noah (CONTRARIAN): ${noahD.verdict} (${noahD.confidence}%) — "${noahD.reasoning}"
Vote: BUY=${counts.BUY} HOLD=${counts.HOLD} SELL=${counts.SELL}
Give final risk-adjusted verdict.`;

  const victorRaw = await callClaude(AGENT_PROMPTS.victor, victorCtx, 0.4);
  const victorD   = safeJSON(victorRaw) || {
    final:        Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0],
    conviction:   3,
    summary:      'Analysis complete.',
    stop_loss:    '-7%',
    max_position: '3-5%',
    key_risk:     'Market uncertainty',
    timeframe:    '4-6 weeks',
  };

  return `${nova_reply}\n\n${formatAnalysisResult(ticker, counts, victorD)}`;
}

// ── LINE WEBHOOK ────────────────────────────────────────

app.post('/webhook',
  line.middleware(lineConfig),
  async (req, res) => {
    res.sendStatus(200); // Reply to LINE immediately

    const events = req.body.events;
    for (const event of events) {
      if (event.type !== 'message' || event.message.type !== 'text') continue;

      const userText  = event.message.text.trim();
      const replyToken = event.replyToken;

      // Skip empty messages
      if (!userText) continue;

      try {
        // Send "typing" indicator first
        await lineClient.showLoadingAnimation({
          chatId:             event.source.userId || event.source.groupId,
          loadingSeconds:     20,
        }).catch(() => {}); // ignore if fails (group chats)

        const result = await orchestrate(userText);

        await lineClient.replyMessage({
          replyToken,
          messages: [{ type: 'text', text: result }],
        });

      } catch (err) {
        console.error('Error:', err.message);
        await lineClient.replyMessage({
          replyToken,
          messages: [{ type: 'text', text: `❌ Nova Error: ${err.message}\nกรุณาลองใหม่ครับ` }],
        }).catch(() => {});
      }
    }
  }
);

// Health check endpoint
app.get('/', (req, res) => {
  res.json({
    status:  'Nova online',
    version: '1.0.0',
    agents:  ['aria', 'marcus', 'diana', 'noah', 'victor'],
    time:    new Date().toISOString(),
  });
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ Nova server running on port ${PORT}`);
  console.log(`📱 LINE Webhook: POST /webhook`);
  console.log(`🤖 Agents: Aria, Marcus, Diana, Noah, Victor`);
});
