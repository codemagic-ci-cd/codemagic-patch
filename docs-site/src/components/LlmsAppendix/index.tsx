import {type ReactNode} from 'react';
import {useDoc} from '@docusaurus/plugin-content-docs/client';

/** Leave a hidden marker for the markdown generator to insert the page's appendix. */
export default function LlmsAppendix(): ReactNode {
  // Custom keys are typed on metadata.frontMatter, not the hook's frontMatter.
  const text = useDoc().metadata.frontMatter.llmsAppendix;
  if (typeof text !== 'string' || text.trim() === '') return null;
  return <div hidden>{text}</div>;
}
