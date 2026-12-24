import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  guidesSidebar: [
    'intro',
    'hosted-quickstart',
    'local-quickstart',
    {
      type: 'category',
      label: 'Introduction',
      collapsible: false,
      collapsed: false,
      items: [
        'introduction/how-it-works',
        'introduction/core-concepts',
        'introduction/comparison',
        'introduction/comparison-capacitor',
        'introduction/pricing',
        'introduction/support',
      ],
    },
    {
      type: 'category',
      label: 'Setup',
      collapsible: false,
      collapsed: false,
      items: [
        {
          type: 'category',
          label: 'App & SDK',
          collapsible: false,
          items: [
            'setup/native-setup',
            'setup/native-setup-capacitor',
            'setup/checking-for-updates',
            'setup/applying-updates',
            'setup/manual-control',
            'setup/testing',
            'setup/first-release',
          ],
        },
        {
          type: 'category',
          label: 'Self-host server',
          collapsible: false,
          items: [
            'setup/install',
            'setup/infrastructure',
            'setup/ongoing-maintenance',
          ],
        },
      ],
    },
    {
      type: 'category',
      label: 'Using Patch',
      collapsible: false,
      collapsed: false,
      items: [
        {
          type: 'category',
          label: 'Releases',
          collapsible: false,
          items: [
            'using-patch/dashboard',
            'using-patch/releasing-updates',
            'using-patch/fingerprinting',
            'using-patch/binary-version-capacitor',
            'using-patch/verify-test-release',
            'using-patch/preparing-for-production',
            'using-patch/production-control',
          ],
        },
        {
          type: 'category',
          label: 'Operations',
          collapsible: false,
          items: [
            'using-patch/ci-integration',
            'using-patch/switching-deployments',
            'using-patch/webhooks',
            'using-patch/analytics',
            'using-patch/security',
            'using-patch/release-gates',
            'using-patch/delivery',
          ],
        },
      ],
    },
    {
      type: 'category',
      label: 'Migration',
      collapsible: false,
      collapsed: false,
      items: [
        'migration/migrating-from-codepush',
        'migration/migrating-from-appflow',
        'migration/migrating-from-expo-updates',
      ],
    },
    {
      type: 'category',
      label: 'Reference',
      collapsible: false,
      collapsed: false,
      items: [
        'reference/sdk-reference',
        'reference/cli-reference',
        'reference/configuration',
        'reference/cdn',
        'reference/operations',
      ],
    },
    'troubleshooting',
    'faq',
  ],
  releasesSidebar: [
    'releases/index',
    'releases/react-native',
    'releases/cli',
    'releases/capacitor-sdk',
    'releases/capacitor-cli',
    'releases/server',
  ],
  // Keeps the docs layout (sidebar column) without listing pages; the
  // theme renders this sidebar's menu as empty.
  roadmapSidebar: ['roadmap'],
};

export default sidebars;
