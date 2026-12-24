/**
 * Vitest cannot intercept the compiled CommonJS require. Resolve the SDK to TypeScript so
 * the React Native mock applies.
 */
const path = require("node:path");

exports.codemagicPatch = function codemagicPatch() {
  return {
    name: "codemagic-patch",
    config() {
      return {
        resolve: {
          alias: [
            {
              find: /^@codemagic\/react-native-patch$/,
              replacement: path.join(__dirname, "src", "index.ts"),
            },
          ],
        },
      };
    },
  };
};
