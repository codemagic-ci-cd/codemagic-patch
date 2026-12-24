// XCTest fixtures initialized in setUp use implicitly unwrapped optionals. Keep stricter
// rules for production sources.
module.exports = {
  ...require('@ionic/swiftlint-config'),
  excluded: [...require('@ionic/swiftlint-config').excluded, '${PWD}/ios/Tests'],
};
