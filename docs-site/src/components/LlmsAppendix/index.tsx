import {type ReactNode} from 'react';

/**
 * Invisible on the human page. The llms plugin replaces this tag in the
 * markdown twin with the page's `llmsAppendix` front matter.
 */
export default function LlmsAppendix(): ReactNode {
  return null;
}
