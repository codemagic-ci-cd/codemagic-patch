import { SLACK_APPS_SETTINGS_URL } from "./providers/slack";

/**
 * Slack app manifest for `/patch`. The Request URL is the same for every team:
 * the server finds the team by the app id Slack sends.
 */
export function slackManifestForApiUrl(
  apiUrl: string,
  options: { redirectUrls?: readonly string[] } = {},
): Record<string, unknown> {
  const redirectUrls = options.redirectUrls ?? [];
  return {
    display_information: {
      name: "Patch",
      description: "Latest release metrics for your Patch deployments",
    },
    features: {
      bot_user: {
        display_name: "Patch",
        always_online: false,
      },
      slash_commands: [
        {
          command: "/patch",
          description: "Latest releases from the last 48 hours",
          url: slackRequestUrl(apiUrl),
          should_escape: false,
        },
      ],
    },
    oauth_config: {
      scopes: {
        bot: ["commands", "chat:write"],
      },
      ...(redirectUrls.length > 0 ? { redirect_urls: [...redirectUrls] } : {}),
    },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      is_hosted: false,
      token_rotation_enabled: false,
    },
  };
}

export function slackRequestUrl(apiUrl: string): string {
  return `${apiUrl.replace(/\/+$/, "")}/slack/commands/patch`;
}

/** Opens Slack's create-from-manifest flow with the Request URL and scopes filled in. */
export function buildSlackAppCreateUrl(apiUrl: string): string {
  return `${SLACK_APPS_SETTINGS_URL}?new_app=1&manifest_json=${encodeURIComponent(
    JSON.stringify(slackManifestForApiUrl(apiUrl)),
  )}`;
}
