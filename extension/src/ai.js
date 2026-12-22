// AI-written step titles, descriptions and guide summary via the Claude API.
import Anthropic from '@anthropic-ai/sdk';
import { getImage } from './db.js';

const MAX_IMAGES = 30;
const IMAGE_WIDTH = 1024;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'steps'],
  properties: {
    title: { type: 'string', description: 'Guide title, starting with a verb, e.g. "Create a purchase order in NetSuite".' },
    summary: { type: 'string', description: '2-4 sentence overview: goal, who it is for, prerequisites.' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'description', 'expected'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string', description: 'Imperative instruction, at most ~12 words.' },
          description: { type: 'string', description: 'Optional extra context; empty string if the title says it all.' },
          expected: { type: 'string', description: 'What the user/agent should see after this step succeeds; empty string if obvious.' },
        },
      },
    },
  },
};

const SYSTEM_HUMAN = `You write clear standard operating procedures (SOPs) from recorded computer workflows (in a browser or in desktop programs).
Each recorded step has an action, the element acted on, the page, and usually a screenshot with the target outlined.
Write for a new employee following along: one imperative instruction per step ("Click **Save**", "Enter the customer's email in **Email**"), bold UI labels with **double asterisks**, no filler.
Typed values that look like example data should be described generically when it reads better (e.g. "Enter the invoice number" rather than a specific number), but keep literal values that must be typed exactly.
Never reveal or guess values marked [REDACTED].
Return one entry per input step, same ids, same order.`;

const SYSTEM_AGENT = `You turn recorded computer workflows (in a browser or in desktop programs) into runbooks that an AI agent (a browser-using or computer-using agent) will follow.
Each recorded step has an action, the element acted on (label, role, and a CSS selector or accessibility identifier), the page URL or program, and usually a screenshot with the target outlined.
For each step write an unambiguous imperative title that names the exact visible label of the element and its role (e.g. "Click the **Save** button in the top-right toolbar"). In the description, add how to locate it if the label is ambiguous, and any input rules or decisions. Fill "expected" with the observable state that confirms success (page or window, heading, message, or field value), so the agent can verify before continuing.
Values marked [REDACTED] are secrets the agent must obtain from its configured credentials; say so instead of inventing them.
The summary should state the goal, starting URL or program, preconditions (e.g. logged in, permissions) and the final success condition.
Return one entry per input step, same ids, same order.`;

async function toBase64Jpeg(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, IMAGE_WIDTH / bmp.width);
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  const buf = new Uint8Array(await out.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { data: btoa(s), k };
}

function stepFacts(step, i) {
  const t = step.target || {};
  const lines = [`Step ${i + 1} (id: ${step.id})`, `Action: ${step.kind}${step.pressEnter ? ' + press Enter' : ''}`];
  if (step.url) lines.push(`Page: ${step.pageTitle || ''} <${step.url}>`);
  if (step.app) lines.push(`Program: ${step.app}, window "${step.pageTitle || ''}"`);
  if (step.kind === 'click' && (step.button || step.clicks)) lines.push(`Mouse: ${step.button || 'left'} button${step.clicks === 2 ? ', double-click' : ''}`);
  if (step.key) lines.push(`Keys: ${step.key}`);
  if (step.target) lines.push(`Element: ${t.role || t.tag || ''} labelled "${t.label || ''}" (selector: ${t.selector || 'n/a'})`);
  if (step.toTarget) lines.push(`Dragged to: ${step.toTarget.role || ''} labelled "${step.toTarget.label || ''}"`);
  if (step.kind === 'type' || step.kind === 'select') lines.push(`Value: ${step.sensitive ? '[REDACTED]' : step.value == null ? '(not captured)' : JSON.stringify(step.value)}`);
  if (step.title) lines.push(`Current title: ${step.title}`);
  if (step.description) lines.push(`Author notes: ${step.description}`);
  if (step.note?.text) lines.push(`Author ${step.note.kind}: ${step.note.text}`);
  return lines.join('\n');
}

export async function generateGuideText(guide, settings, onProgress = () => {}) {
  if (!settings.apiKey) throw new Error('Add your Anthropic API key in Settings first.');
  const client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });

  onProgress('Preparing screenshots…');
  const content = [{
    type: 'text',
    text: `Guide working title: ${guide.title}\n${guide.summary ? `Author's summary: ${guide.summary}\n` : ''}Audience: ${guide.audience === 'agent' ? 'AI agent' : 'people (SOP)'}\nRecorded steps follow.`,
  }];
  let images = 0;
  for (const [i, step] of guide.steps.entries()) {
    content.push({ type: 'text', text: stepFacts(step, i) });
    if (settings.aiImages && step.screenshotId && step.showScreenshot && images < MAX_IMAGES) {
      const blob = await getImage(step.screenshotId);
      if (blob) {
        const { data, k } = await toBase64Jpeg(blob);
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
        if (step.highlight) {
          const h = step.highlight;
          content.push({ type: 'text', text: `(Target outlined at x=${Math.round(h.x * k)}, y=${Math.round(h.y * k)}, ${Math.round(h.w * k)}×${Math.round(h.h * k)}px in this screenshot.)` });
        }
        images++;
      }
    }
  }

  onProgress('Claude is writing the guide…');
  const stream = client.beta.messages.stream({
    model: settings.model || 'claude-opus-5-5',
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: guide.audience === 'agent' ? SYSTEM_AGENT : SYSTEM_HUMAN,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content }],
  });
  const msg = await stream.finalMessage();

  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to write this guide.');
  if (msg.stop_reason === 'max_tokens') throw new Error('The response was cut off. Try splitting the guide into smaller parts.');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let out;
  try { out = JSON.parse(text); } catch { throw new Error('Claude returned an unreadable response. Please try again.'); }
  return out;
}

export function describeApiError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'Your API key was rejected. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to that model.';
  if (e instanceof Anthropic.NotFoundError) return 'Model not found. Check the model name in Settings.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by the API. Wait a minute and try again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the Claude API. Check your connection.';
  if (e instanceof Anthropic.APIError) return `Claude API error: ${e.message}`;
  return e?.message || String(e);
}
