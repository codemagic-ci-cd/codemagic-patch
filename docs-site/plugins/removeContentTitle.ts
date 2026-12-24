type Node = {
  type: string;
  name?: string | null;
  depth?: number;
  children?: Node[];
};

type File = {data: {frontMatter?: Record<string, unknown>}};

/**
 * Drops the `<header><h1>` Docusaurus makes from a page's leading `# Title`.
 *
 * `src/theme/DocItem/Content` renders that title itself, next to the Send to
 * AI button, so leaving it in the content puts two H1s on every page. The
 * title text still reaches the theme as `contentTitle`. Pages with
 * `hide_title` have no title row, so they keep theirs.
 */
export default function removeContentTitle() {
  return (root: Node, file: File): void => {
    if (file.data.frontMatter?.hide_title === true || !root.children) {
      return;
    }
    const index = root.children.findIndex(
      ({type, name, children}) =>
        type === 'mdxJsxFlowElement' &&
        name === 'header' &&
        children?.length === 1 &&
        children[0].type === 'heading' &&
        children[0].depth === 1,
    );
    if (index !== -1) {
      root.children.splice(index, 1);
    }
  };
}
