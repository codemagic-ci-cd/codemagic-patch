// Zero-apps panel: welcome copy, Create app, CLI note, and a docs-style
// framework picker for the setup-skill paste-to-agent prompt. Left-aligned
// (not the centered EmptyState chrome) so it reads as page content.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  PRODUCT_NAME,
  skillsInstallPromptFor,
  type SkillsFramework,
} from "../branding";
import { buttonVariants } from "../components/ui/Button";
import {
  CheckIcon,
  CopyIcon,
  useCopyState,
} from "../components/ui/Copyable";

const FRAMEWORKS: { value: SkillsFramework; label: string }[] = [
  { value: "react-native", label: "React Native" },
  { value: "capacitor", label: "Capacitor" },
];

export interface AppsEmptyOnboardingProps {
  canCreate: boolean;
  onCreate: () => void;
  createIcon: ReactNode;
}

export function AppsEmptyOnboarding({
  canCreate,
  onCreate,
  createIcon,
}: AppsEmptyOnboardingProps) {
  const [framework, setFramework] = useState<SkillsFramework>("react-native");
  const frameworkGroupId = useId();
  const prompt = skillsInstallPromptFor(framework);

  return (
    <div className="flex justify-center px-1 py-8">
      <div className="w-full max-w-[52ch] text-left">
        <h3 className="text-[17px] font-semibold text-fg">
          Welcome to {PRODUCT_NAME}
        </h3>
        <p className="mt-1.5 text-[13px] text-fg-2">
          Here is the dashboard for your team. Create an app to get Staging and
          Production deployments.
        </p>
        {canCreate ? (
          <button
            type="button"
            className={`${buttonVariants({ intent: "primary" })} mt-4`}
            onClick={onCreate}
          >
            {createIcon} Create app
          </button>
        ) : null}

        <div className="mt-6 border-t border-border pt-5">
          <h3 className="text-[15px] font-semibold text-fg">
            Adding the Patch skill for AIs
          </h3>
          <p className="mt-1.5 text-[13px] text-fg-2">
            All the metrics and controls in the dashboard can also be accessed
            with the{" "}
            <code className="font-mono text-[12.5px] text-fg">cmpatch</code> CLI.
          </p>
          <p className="mt-3 text-[13px] text-fg-2">
            Paste this to your coding agent to install the skill:
          </p>
          <div
            className="mt-3 flex flex-wrap gap-x-4 gap-y-2"
            role="radiogroup"
            aria-label="Framework"
          >
            {FRAMEWORKS.map((option) => {
              const checked = option.value === framework;
              return (
                <label
                  key={option.value}
                  className={`inline-flex cursor-pointer items-center gap-2 text-[13px] ${
                    checked ? "font-semibold text-blue" : "text-fg"
                  }`}
                >
                  <input
                    type="radio"
                    className="m-0 accent-blue"
                    name={frameworkGroupId}
                    value={option.value}
                    checked={checked}
                    onChange={() => setFramework(option.value)}
                  />
                  {option.label}
                </label>
              );
            })}
          </div>
          <div className="mt-2.5">
            <SkillInstallPrompt value={prompt} />
          </div>
        </div>
      </div>
    </div>
  );
}

function SkillInstallPrompt({ value }: { value: string }) {
  const { state, copy } = useCopyState();
  const codeRef = useRef<HTMLPreElement>(null);
  const copied = state === "copied";

  const selectPrompt = () => {
    const node = codeRef.current;
    if (node === null) {
      return;
    }
    const selection = window.getSelection();
    if (selection === null) {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  useEffect(() => {
    if (state === "fallback") {
      selectPrompt();
    }
  }, [state]);

  return (
    <div
      className={`rounded-sm border px-3 py-2.5 text-left ${
        copied ? "border-green bg-green-tint" : "border-border bg-surface-2"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <pre
          ref={codeRef}
          className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[12.5px] font-semibold text-fg"
        >
          {value}
        </pre>
        <button
          type="button"
          className={`grid size-7 shrink-0 place-items-center rounded-[7px] border-0 bg-transparent [transition:.13s] hover:bg-surface-3 ${
            copied ? "text-green-deep" : "text-fg-3 hover:text-blue"
          }`}
          aria-label="Copy skills install prompt"
          onClick={() => {
            if (state === "fallback") {
              selectPrompt();
              return;
            }
            void copy(value);
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </button>
      </div>
      <span role="status" className="sr-only">
        {copied
          ? "Copied to clipboard"
          : state === "fallback"
            ? "Clipboard unavailable, prompt selected, copy it manually"
            : ""}
      </span>
    </div>
  );
}
