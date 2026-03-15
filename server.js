const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const DATA_FILE = path.join(__dirname, 'data.json');
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const RESEND_KEY = process.env.RESEND_API_KEY;
const USER_EMAIL = process.env.USER_EMAIL || 'Ethan.Rand@EntainGroup.com';

// ── Data helpers ──────────────────────────────────────
function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch(e) { console.error('Load data error:', e.message); }
  return { workstreams: [], tasks: [], notes: [] };
}

function saveData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch(e) { console.error('Save data error:', e.message); }
}

function today() { return new Date().toISOString().slice(0,10); }

function weekStart() {
  const d = new Date();
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  d.setDate(diff);
  return d.toISOString().slice(0,10);
}

function getWsSummary(data) {
  const active = data.workstreams.filter(w => w.status === 'In progress');
  if (!active.length) return 'No active workstreams yet.';
  return active.map(w => `"${w.name}" (${w.area || 'strategy'}): ${w.desc || 'No description'}`).join(' | ');
}

function getWeekNotes(data) {
  const ws = weekStart();
  const items = data.notes.filter(n => n.date >= ws);
  if (!items.length) return 'No notes logged this week.';
  return items.map(n => `[${n.type}${n.wsName ? ' — ' + n.wsName : ''}]: ${n.text}`).join('\n');
}

function getCompletedTasks(data) {
  const ws = weekStart();
  const done = data.tasks.filter(t => t.done && t.doneDate >= ws);
  if (!done.length) return 'None logged yet.';
  return done.map(t => t.name).join(', ');
}

// ── Director questions (personalised to Ethan's dev plan) ─
const DIRECTOR_QUESTIONS = [
  "Ross wants you to stop producing wish lists and start making full proposals. What's on your plate right now that you've been listing rather than deciding? What is your actual recommendation?",
  "Seven launches in August. If you were presenting 'What should Seven look like in 2027?' to JB, Ben, and Phil next month — what's the opening slide?",
  "The Battenhall workshop is coming. What's one example of a great FTP game launch you could bring to that room that nobody else will have thought of?",
  "Ross said: 'You're sometimes hearing about roadmap decisions for the first time.' What's one engineering or product conversation you should be in — and aren't?",
  "Your core ambition: 'If Ross is off for two weeks, people say it's fine, Ethan's got it.' What would need to be true for that to happen by end of season one?",
  "The 7-player-usage rule — you believe in it, the research pushes back. How would you make and defend that case to a room of sceptics?",
  "You've hosted two All-Hands with 150 people in the room. What's the strategic idea you'd put on that stage that you haven't said out loud yet?",
  "Belief costs nothing. What's one proactive piece of work you've been sitting on that you haven't brought to Ross — and what's stopping you?",
  "Axium AI is your main product feature for launch. Six months from now, what does the ideal Axium integration look like — and are you working backwards from that?",
  "Super 6 has engagement drift. Seven has the same risk. What's the one feature or mechanic that would make a user come back in week 12 of the season when they're 0 for 11?"
];

// ── Anthropic helper ──────────────────────────────────
async function callAI(prompt, maxTokens = 600) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await res.json();
  return data.content?.filter(b => b.type === 'text').map(b => b.text).join('') || '';
}

// ── Resend helper ─────────────────────────────────────
async function sendEmail(subject, body) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${RESEND_KEY}`
    },
    body: JSON.stringify({
      from: 'Strategist <onboarding@resend.dev>',
      to: USER_EMAIL,
      subject,
      text: body
    })
  });
  return res.json();
}

// ── Routes ────────────────────────────────────────────

// Keep alive ping
app.get('/ping', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// Sync data from frontend
app.post('/api/sync', (req, res) => {
  try {
    saveData(req.body);
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Get data (for frontend to load on startup)
app.get('/api/data', (req, res) => {
  res.json(loadData());
});

// Anthropic proxy — so GitHub Pages frontend can call AI
app.post('/api/chat', async (req, res) => {
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(req.body)
    });
    const data = await response.json();
    res.json(data);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Manual trigger — send morning briefing now (for testing)
app.post('/api/send-briefing', async (req, res) => {
  try {
    await sendMorningBriefing();
    res.json({ ok: true, message: 'Morning briefing sent' });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Manual trigger — send weekly report now
app.post('/api/send-report', async (req, res) => {
  try {
    await sendFridayReport();
    res.json({ ok: true, message: 'Weekly report sent' });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Scheduled email functions ─────────────────────────

async function sendMorningBriefing() {
  console.log('Sending morning briefing...');
  const data = loadData();
  const t = today();
  const overdue = data.tasks.filter(x => x.due && x.due < t && !x.done).map(x => x.name).join(', ') || 'None';
  const todayTasks = data.tasks.filter(x => x.due === t && !x.done).map(x => `[${x.priority}] ${x.name}`).join('\n') || 'No tasks scheduled for today — consider adding some.';
  const q = DIRECTOR_QUESTIONS[new Date().getDay() % DIRECTOR_QUESTIONS.length];

  const briefing = await callAI(`Write a sharp morning briefing for Ethan Rand. He is a Strategy Analyst at Angstrom Sports building toward Director of Strategy level. Context: He works on Seven (free-to-play football game, pick 7 players to score first or last goal, linked to Ladbrokes, goal to beat Super 6, August 2026 launch). His manager Ross Jarvis wants him to be more assertive with proposals, think bigger picture, communicate proactively, and be more embedded in product and engineering decisions. His dev plan says: stop producing wish lists, own the full argument, take a step back strategically. Write ONLY the email body in plain text with these sections:

📋 TODAY'S PRIORITIES
${todayTasks}
Frame each task at Director level — what's the real strategic objective?

⚠️ OVERDUE  
${overdue === 'None' ? 'Clean slate. Keep it that way.' : 'Still outstanding: ' + overdue + '. These need resolving today.'}

🔄 WORKSTREAM PULSE
${getWsSummary(data)}
One sharp sentence per workstream — what needs to move today and why it matters.

🧠 DIRECTOR QUESTION
${q}

💡 PROACTIVE IDEA
One high-impact self-initiated piece of work tied to active workstreams that nobody has asked for — but that would make Ross say "good spot".

Under 280 words. Sharp, direct, like a trusted colleague who knows exactly what Ethan is building toward. Sign off: "Belief costs nothing."`, 600);

  await sendEmail(`Strategist — Morning Briefing · ${t}`, briefing || `Good morning, Ethan.\n\nYour briefing could not be generated — add your workstreams and tasks in Strategist to unlock this.\n\nBelief costs nothing.`);
  console.log('Morning briefing sent:', t);
}

async function sendMiddayNudge() {
  console.log('Sending midday nudge...');
  const data = loadData();
  const t = today();
  const todayTasks = data.tasks.filter(x => x.due === t && !x.done);
  const taskCount = todayTasks.length;

  const body = `Midday check-in, Ethan.

One question: what have you made progress on this morning?

Log a note in Strategist — even one line. It takes 30 seconds and it feeds your Friday report. If you log nothing, the report is hollow.

${taskCount > 0 ? `You have ${taskCount} task${taskCount > 1 ? 's' : ''} due today. Don't let them drift.` : 'No tasks due today — are you working on something worth logging?'}

If you haven't sent Ross or Ben a Teams message today, do it before 5pm. A single line is enough. Don't let them come to you.

Belief costs nothing.`;

  await sendEmail(`Strategist — Midday check-in · ${t}`, body);
  console.log('Midday nudge sent:', t);
}

async function sendFridayReport() {
  console.log('Sending Friday report...');
  const data = loadData();
  const t = today();
  const wsSummary = getWsSummary(data);
  const weekNotes = getWeekNotes(data);
  const doneTasks = getCompletedTasks(data);

  const report = await callAI(`Write a polished weekly status report for Ethan Rand — Strategy Analyst at Angstrom Sports — to send to Ross Jarvis (Director of Strategy) and Ben Porter (Strategy Manager). Context: Seven is a free-to-play football game linked to Ladbrokes, launching August 2026, goal to beat Super 6 in the UK OSB market. Brand tagline: "Belief costs nothing." Active workstreams: ${wsSummary}. Notes this week: ${weekNotes}. Completed tasks: ${doneTasks}. Write a complete email including subject line. Structure: Subject line / Opening headline (the week's single most important development, one sentence) / Workstream updates (impact-led bullets — what moved, what it means strategically, not just activity) / Decisions made this week / Risks or blockers with Ethan's recommended action / Next week priorities / What Ethan needs from Ross and Ben. Tone: confident, senior-readership-ready — they should skim it in 90 seconds and feel fully informed. End with a forward-looking sentence that demonstrates Ethan is thinking beyond the immediate task.`, 800);

  const body = `Your weekly report draft is ready, Ethan. Review it, adjust anything you want, then send to Ross and Ben.\n\n---\n\n${report}\n\n---\n\nGenerated by Strategist. Belief costs nothing.`;

  await sendEmail(`Strategist — Weekly Report Draft · ${t}`, body);
  console.log('Friday report sent:', t);
}

// ── Scheduled jobs ────────────────────────────────────
// All times UTC. UK is UTC+0 (winter) / UTC+1 (BST summer)
// 8am UK = 7am UTC (winter) / 7am UTC (summer, BST = UTC+1 so 7am UTC = 8am BST)
// Using 7am UTC to cover both

cron.schedule('0 8 * * 1-5', sendMorningBriefing, { timezone: 'America/New_York' });
cron.schedule('0 12 * * 1-5', sendMiddayNudge, { timezone: 'America/New_York' });
cron.schedule('0 16 * * 5', sendFridayReport, { timezone: 'America/New_York' });

// ── Start ─────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Strategist backend running on port ${PORT}`);
  console.log(`User email: ${USER_EMAIL}`);
  console.log('Scheduled: 8am briefing, 12pm nudge, 4pm Friday report (London time)');
});
