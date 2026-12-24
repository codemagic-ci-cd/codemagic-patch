import fs from 'node:fs/promises';
import path from 'node:path';

import matter from 'gray-matter';
import type {LoadContext, Plugin} from '@docusaurus/types';
import type {
  DocMetadata,
  LoadedContent as DocsLoadedContent,
} from '@docusaurus/plugin-content-docs';
// Same cleanup docusaurus-plugin-llms applies to llms-full.txt, so the
// per-page twins and the full file read the same.
import {
  cleanMarkdownContent,
  resolvePartialImports,
} from 'docusaurus-plugin-llms/lib/utils';

import {markdownTwinPath} from '../../src/utils/markdownTwin';
import {LLMS_SECTIONS, LLMS_START_HERE} from './sections';

/**
 * Publish markdown at the same URLs in development and production so the Send to AI menu
 * works before a build.
 */

type Options = {title: string; description: string};

const UI_COMPONENT_LINE = /^\s*<[A-Z][A-Za-z0-9]*\s*\/?>\s*$/;
const LLMS_APPENDIX_LINE = /^\s*<LlmsAppendix\s*\/>\s*$/;
const MDX_COMMENT = /\{\/\*[\s\S]*?\*\/\}/g;

const AI_ADMONITION_BLOCK =
  /:::info Using these docs with AI\nUse this button to send your AI assistant to the full markdown index\.\n\n:::\n\n?/;

function sourcePath(siteDir: string, doc: DocMetadata): string {
  return path.join(siteDir, doc.source.replace(/^@site\//, ''));
}

function frontMatterString(doc: DocMetadata, key: string): string {
  const value = (doc.frontMatter as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

const SKIP_SECTION_INDEX = /^(releases\/|roadmap$)/;

// Labels that do not name a question. A heading stays when someone might
// search for those words ("Dry runs and inspection", "Per-pull-request deployments").
const SKIP_HEADINGS = new Set([
  'next steps',
  'related',
  'see also',
  'where to go next',
  'summary',
  'best practices',
  'prerequisites',
  'what you need',
  'before you start',
  'checklist',
  'help and support',
  'navigation',
  'not covered yet',
  'version control',
  'ways to publish',
  'why it matters',
  'concept mapping',
  'common features',
  'key differences',
  'what most ota tools share',
  'what goes into it',
  'how it helps',
  'example production workflow',
  'example rollout monitoring workflow',
]);

/** H2s for the llms.txt index. Release notes are dated headings, so they are omitted. */
function sectionHeadings(markdown: string): string[] {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const headings: string[] = [];
  let inFence = false;
  for (const line of body.split('\n')) {
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^##\s+(.+?)\s*(?:\{#[^}]+\})?\s*$/.exec(line);
    if (!match) continue;
    const text = match[1].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
    if (SKIP_HEADINGS.has(text.toLowerCase())) continue;
    headings.push(text);
  }
  return headings;
}

async function renderTwin(
  siteDir: string,
  doc: DocMetadata,
  banner: string,
): Promise<string> {
  const filePath = sourcePath(siteDir, doc);
  const {content} = matter(await fs.readFile(filePath, 'utf8'));
  const cleaned = cleanMarkdownContent(
    await resolvePartialImports(content, filePath),
    true,
    true,
  );

  const appendix = frontMatterString(doc, 'llmsAppendix');

  // MDX comments are authoring notes; they never render, so they never ship.
  // `<LlmsAppendix />` is replaced with `llmsAppendix` front matter when present.
  let appendixPlaced = false;
  const lines = cleaned
    .replace(MDX_COMMENT, '')
    .trimStart()
    .split('\n')
    .flatMap((line) => {
      if (LLMS_APPENDIX_LINE.test(line)) {
        appendixPlaced = true;
        return appendix ? ['', appendix, ''] : [];
      }
      if (UI_COMPONENT_LINE.test(line)) {
        return [];
      }
      return [line];
    });
  // The twin's heading is the page's own H1 when it has one. A page with
  // hide_title can have a search title (doc.title) that differs from its H1.
  let heading = doc.title;
  const firstLine = lines.findIndex((line) => line.trim() !== '');
  if (firstLine >= 0 && /^# \S/.test(lines[firstLine].trim())) {
    heading = lines[firstLine].trim().slice(2).trim();
    lines.splice(firstLine, 1);
  }
  let body = lines
    .join('\n')
    .replace(AI_ADMONITION_BLOCK, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (appendix && !appendixPlaced) {
    body = body ? `${body}\n\n${appendix}` : appendix;
  }

  const description = frontMatterString(doc, 'description');
  const header = description
    ? `# ${heading}\n\n> ${description}`
    : `# ${heading}`;

  return body
    ? `${banner}\n\n${header}\n\n${body}\n`
    : `${banner}\n\n${header}\n`;
}

function renderLlmsTxt(
  options: Options,
  docsById: Map<string, DocMetadata>,
  absoluteUrl: (urlPath: string) => string,
  headingsById: Map<string, string[]>,
): string {
  const twinUrl = (docId: string): string => {
    const doc = docsById.get(docId);
    if (!doc) {
      throw new Error(
        `llms plugin: plugins/llms/sections.ts names doc "${docId}", which does not exist`,
      );
    }
    return absoluteUrl(markdownTwinPath(doc.permalink));
  };

  const lines = [
    `# ${options.title}`,
    '',
    `> ${options.description}`,
    '',
    'Codemagic Patch is over-the-air (OTA) updates for React Native and Capacitor. The usual path is Codemagic-hosted Patch: install the patch-react-native-setup skill from codemagic-ci-cd/codemagic-skills for React Native and Expo, or install the patch-capacitor-setup skill from codemagic-ci-cd/codemagic-skills for Capacitor and Ionic.',
    '',
    '**Where to start**',
    ...LLMS_START_HERE.map(({label, docId}) => `- [${label}](${twinUrl(docId)})`),
    '',
    'Sections below mirror the docs sidebar. **Optional** lists secondary pages (FAQ, troubleshooting)—skip when you need a shorter context.',
  ];

  const assigned = new Set<string>();
  for (const section of LLMS_SECTIONS) {
    lines.push('', `## ${section.label}`, '');
    for (const docId of section.docIds) {
      const url = twinUrl(docId);
      const doc = docsById.get(docId)!;
      assigned.add(docId);
      const description = (
        frontMatterString(doc, 'llmsDescription') ||
        frontMatterString(doc, 'description')
      ).replace(/\s+/g, ' ').trim();
      lines.push(
        description
          ? `- [${doc.title}](${url}): ${description}`
          : `- [${doc.title}](${url})`,
      );
      for (const heading of headingsById.get(docId) ?? []) {
        lines.push(`  - ${heading}`);
      }
    }
  }

  for (const docId of docsById.keys()) {
    if (!assigned.has(docId)) {
      console.warn(
        `llms plugin: "${docId}" is not assigned to an llms.txt section in plugins/llms/sections.ts`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export default function llmsPlugin(
  context: LoadContext,
  options: Options,
): Plugin {
  const {siteDir, siteConfig, baseUrl, outDir, generatedFilesDir} = context;
  const devDir = path.join(generatedFilesDir, 'llms');
  const absoluteUrl = (urlPath: string) => `${siteConfig.url}${urlPath}`;
  const llmsTxtPath = `${baseUrl}llms.txt`;

  let files = new Map<string, string>();

  async function writeFiles(rootDir: string): Promise<void> {
    for (const [urlPath, contents] of files) {
      const filePath = path.join(rootDir, urlPath.slice(baseUrl.length));
      await fs.mkdir(path.dirname(filePath), {recursive: true});
      await fs.writeFile(filePath, contents);
    }
  }

  return {
    name: 'llms',

    async allContentLoaded({allContent}) {
      const docsContent = allContent['docusaurus-plugin-content-docs']
        ?.default as DocsLoadedContent | undefined;
      const docs = docsContent?.loadedVersions.flatMap((v) => v.docs) ?? [];
      const docsById = new Map(docs.map((doc) => [doc.id, doc]));
      const headingsById = new Map<string, string[]>();
      await Promise.all(
        docs.map(async (doc) => {
          if (SKIP_SECTION_INDEX.test(doc.id)) return;
          const markdown = await fs.readFile(sourcePath(siteDir, doc), 'utf8');
          headingsById.set(doc.id, sectionHeadings(markdown));
        }),
      );

      const banner = [
        '> ## Documentation Index',
        `> Fetch the complete documentation index at: ${absoluteUrl(llmsTxtPath)}`,
        '> Use this file to discover all available pages before exploring further.',
      ].join('\n');

      const next = new Map<string, string>();
      next.set(
        llmsTxtPath,
        renderLlmsTxt(options, docsById, absoluteUrl, headingsById),
      );
      for (const doc of docs) {
        next.set(
          markdownTwinPath(doc.permalink),
          await renderTwin(siteDir, doc, banner),
        );
      }
      files = next;

      await fs.rm(devDir, {recursive: true, force: true});
      await writeFiles(devDir);
    },

    configureWebpack(_config, isServer) {
      if (isServer) {
        return {};
      }
      return {
        devServer: {
          static: [{publicPath: baseUrl, directory: devDir, watch: false}],
        },
      } as ReturnType<NonNullable<Plugin['configureWebpack']>>;
    },

    async postBuild() {
      await writeFiles(outDir);
      console.log(
        `llms plugin: wrote ${llmsTxtPath} and ${files.size - 1} markdown twins`,
      );
    },
  };
}
