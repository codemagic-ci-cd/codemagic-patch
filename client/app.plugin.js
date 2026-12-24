// Source installs must build the compiled plugin before Expo prebuild.
module.exports = require('./plugin/build/withCodemagicPatch').default;
