import React, {type ReactNode} from 'react';
import clsx from 'clsx';
import {useStorageSlot} from '@docusaurus/theme-common';
import {useHistory, useLocation} from '@docusaurus/router';
import CodeBlock from '@theme/CodeBlock';

import {
  SDK_TAB_CAPACITOR,
  SDK_TAB_REACT_NATIVE,
  SDK_TAB_STORAGE_KEY,
} from '@site/src/components/SdkTabs/constants';
import {
  type SdkId,
  useSelectedSdk,
  withSdkSearch,
} from '@site/src/components/SdkTabs/useSelectedSdk';

import styles from './styles.module.css';

const FRAMEWORKS = [
  {value: SDK_TAB_REACT_NATIVE, label: 'React Native', skill: 'patch-react-native-setup'},
  {value: SDK_TAB_CAPACITOR, label: 'Capacitor', skill: 'patch-capacitor-setup'},
] as const;

function skillFor(sdk: SdkId): string {
  return (
    FRAMEWORKS.find((framework) => framework.value === sdk)?.skill ??
    'patch-react-native-setup'
  );
}

export default function PatchSkillInstall(): ReactNode {
  const selected = useSelectedSdk();
  const [, slot] = useStorageSlot(SDK_TAB_STORAGE_KEY);
  const location = useLocation();
  const history = useHistory();
  const skill = skillFor(selected);

  const selectFramework = (sdk: SdkId) => {
    slot.set(sdk);
    history.replace(
      `${location.pathname}${withSdkSearch(location.search, sdk)}${location.hash}`,
    );
  };

  return (
    <>
      <div
        className={styles.frameworks}
        role="radiogroup"
        aria-label="Framework">
        {FRAMEWORKS.map((framework) => {
          const checked = framework.value === selected;
          return (
            <label
              key={framework.value}
              className={clsx(styles.option, checked && styles.optionChecked)}>
              <input
                type="radio"
                name="patch-skill-framework"
                value={framework.value}
                checked={checked}
                onChange={() => selectFramework(framework.value)}
              />
              <span>{framework.label}</span>
            </label>
          );
        })}
      </div>
      <CodeBlock language="text">
        {`Install the ${skill} skill from codemagic-ci-cd/codemagic-skills`}
      </CodeBlock>
    </>
  );
}
