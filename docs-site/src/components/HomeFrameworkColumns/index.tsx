import React, {type ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';

import {
  SDK_TAB_CAPACITOR,
  SDK_TAB_REACT_NATIVE,
} from '@site/src/components/SdkTabs/constants';

import styles from './styles.module.css';

const COLUMNS = [
  {
    title: 'React Native',
    sdk: SDK_TAB_REACT_NATIVE,
  },
  {
    title: 'Capacitor',
    sdk: SDK_TAB_CAPACITOR,
  },
] as const;

function FrameworkColumn({
  title,
  sdk,
}: (typeof COLUMNS)[number]): ReactNode {
  const hostedQuickstart = useBaseUrl('/hosted-quickstart');
  const selfHostedQuickstart = useBaseUrl('/local-quickstart');

  return (
    <div className={styles.column}>
      <h2 className={styles.title}>{title}</h2>
      <ul className={styles.list}>
        <li>
          <Link to={`${hostedQuickstart}?sdk=${sdk}`}>Hosted quickstart</Link>
        </li>
        <li>
          <Link to={`${selfHostedQuickstart}?sdk=${sdk}`}>
            Self-hosted quickstart
          </Link>
        </li>
      </ul>
    </div>
  );
}

export default function HomeFrameworkColumns(): ReactNode {
  return (
    <div className={styles.grid}>
      {COLUMNS.map((column) => (
        <FrameworkColumn key={column.sdk} {...column} />
      ))}
    </div>
  );
}
