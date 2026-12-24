// Resolve config plugins through expo so prebuild uses the host SDK's matching version,
// including in strict dependency layouts.
import { type ConfigPlugin, createRunOncePlugin, withPlugins } from 'expo/config-plugins';
import type { CodemagicPatchPluginProps } from './types';
import { validatePluginProps } from './validateConfig';
import { withIosBundleURL } from './withIosBundleURL';
import { withIosConfig } from './withIosConfig';
import { withAndroidBundleFile } from './withAndroidBundleFile';
import { withAndroidConfig } from './withAndroidConfig';
import { withAndroidBuildMetadata, withIosBuildMetadata } from './withBuildMetadata';

const withCodemagicPatch: ConfigPlugin<CodemagicPatchPluginProps> = (config, props = {}) => {
  validatePluginProps(props);

  const plugins: Parameters<typeof withPlugins>[1] = [];

  if (props.ios) {
    plugins.push(createRunOncePlugin(withIosBundleURL, '@codemagic/react-native-patch:ios-bundle'));
    plugins.push([withIosConfig, props.ios]);
    plugins.push(withIosBuildMetadata);
  }
  if (props.android) {
    plugins.push(createRunOncePlugin(withAndroidBundleFile, '@codemagic/react-native-patch:android-bundle'));
    plugins.push([withAndroidConfig, props.android]);
    plugins.push(withAndroidBuildMetadata);
  }

  return withPlugins(config, plugins);
};

export default withCodemagicPatch;
