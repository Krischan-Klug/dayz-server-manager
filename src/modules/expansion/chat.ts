// Expansion's chat in the admin log. With "Chat": 1 in its LogsSettings.json, Expansion's chat
// writes every message there (`chat_scripts.pbo`), with the name of its channel: Direct, Global,
// Team, Transport, Admin, Radio, Megaphone, PAS, System or BattlEye.
import type { ChatLine } from '../../players/chat.js';

const LINE = /^\[Chat - ([^\]]+)\]\("(.+?)"\(id=[^)]*\)\): (.*)$/;

/** A message from the part of an admin log line after its time, `[Chat - Global]("Name"(id=…)): text`, else null. */
export function expansionChat(entry: string): ChatLine | null {
  const match = LINE.exec(entry);
  return match && { channel: match[1]!, name: match[2]!, text: match[3]! };
}
