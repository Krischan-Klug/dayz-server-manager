import { describe, expect, it } from 'vitest';
import { expansionChat } from './chat.js';

describe('expansionChat', () => {
  it('reads the channel, name and text of a line, without the ID', () => {
    expect(expansionChat('[Chat - Global]("Ann (2)"(id=AbC-_12=)): hello (all): ok')).toEqual({ channel: 'Global', name: 'Ann (2)', text: 'hello (all): ok' });
    expect(expansionChat('[Chat - Team]("Bob"(id=x)): ')).toEqual({ channel: 'Team', name: 'Bob', text: '' });
  });

  it('ignores everything else', () => {
    for (const entry of ['Chat("Ann"(id=x)): hi', '[Chat - Global]("Ann"): hi', '[Chat - ]("Ann"(id=x)): hi', 'Player "Ann" (id=x) is connected']) {
      expect(expansionChat(entry)).toBeNull();
    }
  });
});
