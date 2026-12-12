import { describe, expect, it } from 'vitest';
import { createMarkdownCompatSchema } from '../compat-schema';
import { parseMarkdown } from '../parser';
import { serializeMarkdown } from '../serializer';
import { emojiFor } from '../../../../../utils/emoji-shortcodes';

describe('emoji shortcodes', () => {
  const schema = createMarkdownCompatSchema();

  it('maps known shortcodes and rejects unknown ones', () => {
    expect(emojiFor('smile')).toBe('😄');
    expect(emojiFor('+1')).toBe('👍');
    expect(emojiFor('not-an-emoji')).toBeNull();
  });

  it('parses :smile: into an atom node and keeps shortcode on round-trip', () => {
    const md = 'Hello :smile: world\n';
    const doc = parseMarkdown(schema, md);
    const paragraph = doc.child(0);
    expect(paragraph.childCount).toBe(3);
    expect(paragraph.child(1).type.name).toBe('emoji');
    expect(paragraph.child(1).attrs.shortcode).toBe('smile');
    expect(serializeMarkdown(doc)).toBe(md);
  });

  it('leaves unknown shortcodes as plain text', () => {
    const doc = parseMarkdown(schema, 'a :unknown_code: b\n');
    expect(doc.child(0).childCount).toBe(1);
    expect(serializeMarkdown(doc)).toContain('unknown_code');
  });
});
