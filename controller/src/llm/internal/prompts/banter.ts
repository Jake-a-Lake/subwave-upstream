// Generate the exchange in one call, then queue.announceExchange renders each
// persona's voice through the serialized chain. Speaker enums stay strict;
// repairing ids could air the wrong voice. castSpeakerIdRule mitigates rejection (#1512).

import { z } from 'zod';
import * as settings from '../../../settings.js';
import { soulBrief } from '../core/pure.js';
import { djObject } from '../strategy/object.js';
import { buildContextLines } from './context.js';
import { onAirLocationGrounding } from './grounding.js';
import fs from 'node:fs';

// Same field set as the free-text script generators (scripts.ts): ambient
// weather stays out (issue #471 — it dominated every segment); the dedicated
// weather skill owns that beat.
const BANTER_CONTEXT_FIELDS = ['date', 'clock', 'time', 'festival', 'show', 'listeners'];

// The exchange stays short by construction: radio banter that runs past ~6
// lines stops being a break and starts being a podcast.
const MIN_LINES = 3;
const MAX_LINES = 6;

const BANTER_ANGLES = [
  'Studio antics and late nights: joke about spilled tea, arguments over takes, broken gear, or funny studio accidents.',
  'Life on the road: cramped tour vans, strange hotel rooms, wild crowds, or getting lost in foreign cities.',
  'Everyday humor and friendly teasing: playful ribbing about non-musical quirks, childhood memories, habits, or inside jokes.',
  'Songwriting origins and studio legends: debating what sparked the lyrics, early acoustic attempts, or funny working titles before the polish.',
  'Off-topic musing: an unhurried passing observation about the day, the weather, human nature, or daily life lightly tied to the room.',
  'Laughing off a mishap: reacting to something funny that just happened in the booth, with deadpan wit and warmth.',
];

function pickBanterAngle(): string {
  const idx = Math.floor(Math.random() * BANTER_ANGLES.length);
  return BANTER_ANGLES[idx]!;
}

function getCachedSongLore(currentTitle?: string | null): string | null {
  if (!currentTitle) return null;
  try {
    const stateDir = process.env.STATE_DIR || '/var/sub-wave';
    const p = `${stateDir}/current-song-lore.json`;
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data?.title && currentTitle.toLowerCase().includes(data.title.toLowerCase()) && data?.lore) {
        return data.lore.slice(0, 600);
      }
    }
  } catch {}
  return null;
}

// Souls ride as briefs, not in full: this block repeats once per cast member
// (host + up to GUESTS_PER_SHOW guests), and it exists to tell the model who
// is in the room, not to hand each one their whole character document.
function castBlock(host: any, guests: any[]): string {
  const entry = (p: any, role: string) =>
    `- ${p.id} — ${p.name} (${role}): ${soulBrief(p.soul) || 'no notes'}`;
  return [entry(host, 'HOST'), ...guests.map((g: any) => entry(g, 'GUEST'))].join('\n');
}

// The exchange's system prompt. Exported pure for the same reason as
// programme.ts's exchangeSystem: the station house rules have to be PROVABLY
// on this path (issue #1420 — they weren't), and a test that only asserts the
// block builder exists is exactly the regression it fails to catch.
export function banterSystem({ host, guests, show = null }: any): string {
  const showClause = show?.name ? ` of "${show.name}"` : '';
  const lang = String(host?.language || '').trim() || 'English';
  // Primary language only (see personaLanguages): a guest's line is spoken
  // and scrubbed as the GUEST, who may not share the host's second script.
  const langClause = ` Everyone speaks ${lang} on air. ${settings.spokenProperNounDirective({ language: lang })}`;
  return `You write short on-air exchanges between the hosts${showClause} on a personal internet radio station, mid-show. This is people who know each other talking in one studio: quick, warm, a little loose — real speech, not sketch comedy or a scripted bit.

The cast (persona id — name (role): voice notes):
${castBlock(host, guests)}

Rules:
- ${MIN_LINES} to ${MAX_LINES} lines total, at least two different speakers. Let the turn-taking breathe — it doesn't have to alternate mechanically, but nobody monologues.
- ${settings.castSpeakerIdRule()}
- Each speaker stays in THEIR OWN character per the voice notes. The host carries the room; guests chip in as themselves.
- Ground it in the room and the moment: talk like real friends in a studio booth. Riff on the track's backstory or history, share a tour or studio memory, playfully tease each other, debate everyday habits (tea, biscuits, sleep, gear), or wander into funny tangents. DO NOT limit yourselves to analyzing chord progressions, time signatures, or music theory — talk like people, not a music textbook.
- This is a conversation, NOT a link: do not introduce, back-announce, or name-drop the next track, do not read a station ident, do not announce the time.
- No greetings or sign-offs — the show is already rolling. No invented listener messages, callers, or events.
- ${onAirLocationGrounding()}
- Plain spoken words only: no stage directions, no asterisks, no emoji. Speaker names in supplied recap are reference-only: never prefix a spoken line with any speaker name or a name-and-colon label; the separate speaker field already routes each line to the right voice.${langClause}${settings.castHouseRulesBlock()}`;
}

// Returns air-ready lines [{ persona, text }] in order, or null when the model
// couldn't produce a usable exchange (fewer than two lines or a single voice
// throughout — a monologue should go through the normal segment paths, not
// masquerade as banter).
export async function generateBanter({
  host, guests, show = null, current = null,
  context = null, recap = null, recentOpeners = null,
}: any) {
  const cast = [host, ...guests];
  const ids = cast.map((p: any) => p.id);
  const schema = z.object({
    lines: z.array(z.object({
      speaker: z.enum(ids as [string, ...string[]]).describe('the persona id of who says this line, from the cast list'),
      text: z.string().min(1).max(400).describe('the spoken line only — one or two short conversational sentences, with no speaker name or label prefix; the separate speaker field selects the voice'),
    })).min(MIN_LINES).max(MAX_LINES).describe('the exchange, in air order'),
  });

  // The host's on-air language governs the room — co-hosts on one show share
  // a broadcast language, same rule as the rest of the station. banterSystem
  // owns the language and spoken-name policy so pure prompt tests cover it.
  const system = banterSystem({ host, guests, show });

  const ctxLines = buildContextLines(context, { contextFields: BANTER_CONTEXT_FIELDS, steer: true });
  if (current?.title) ctxLines.push(`On air right now: "${current.title}" by ${current.artist || 'unknown'}`);

  const lore = getCachedSongLore(current?.title);
  if (lore) {
    ctxLines.push(`Behind-the-scenes recording & creation lore for "${current.title}":\n${lore}`);
  }

  const angle = pickBanterAngle();
  if (angle) {
    ctxLines.push(`Tone / conversation seed: ${angle}`);
  }

  if (recap) ctxLines.push(`Already said on air recently (do not repeat these topics or phrasing):\n${recap}`);
  if (recentOpeners?.length) ctxLines.push(`Recent opening words (start the first line differently): ${recentOpeners.join(' | ')}`);
  const prompt = `${ctxLines.join('\n')}\n\nWrite the exchange.`;

  const out = await djObject({
    system,
    prompt,
    schema,
    temperature: 0.95,
    kind: 'generateBanter',
  });

  const byId = new Map(cast.map((p: any) => [p.id, p]));
  const lines = (out?.lines || [])
    .map((l: any) => ({ persona: byId.get(l.speaker), text: String(l.text || '').trim() }))
    .filter((l: any) => l.persona && l.text);
  const speakers = new Set(lines.map((l: any) => l.persona.id));
  if (lines.length < 2 || speakers.size < 2) return null;
  return lines;
}
