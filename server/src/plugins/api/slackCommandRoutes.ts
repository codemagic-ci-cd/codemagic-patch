import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyPluginAsync,
  FastifyReply,
} from "fastify";

import type { SlackCommandConnection } from "../../repositories";
import { SLACK_APP_ID_PATTERN } from "../../slack/appId";
import { digestFromHandlers, type SlackDigestHandlers } from "../../slack/digest";
import { isFreshSlackTimestamp, verifySlackRequest } from "../../slack/signature";

/**
 * Without the lookup and the list handlers (no database) the route still
 * answers Slack's Request URL `ssl_check`, and refuses everything else.
 */
export type SlackCommandRoutesOptions = Partial<SlackDigestHandlers> & {
  findConnectionBySlackAppId?: (slackAppId: string) => Promise<SlackCommandConnection | null>;
};

/** Slash-command payloads are a few hundred bytes; the app default is the upload limit. */
const SLACK_COMMAND_BODY_LIMIT_BYTES = 64 * 1024;
const SLACK_SIGNATURE_PATTERN = /^v0=[0-9a-f]{64}$/;
const SLACK_RESPONSE_URL_HOSTS: ReadonlySet<string> = new Set([
  "hooks.slack.com",
  "hooks.slack-gov.com",
]);
const RESPONSE_URL_TIMEOUT_MS = 10_000;

/**
 * Public Slack slash-command endpoint (`server-tech-spec.md` → Slack `/patch`
 * command). Each team connects its own Slack app; the request's `api_app_id`
 * picks the team, whose signing secret then verifies it.
 */
export const slackCommandRoutes: FastifyPluginAsync<SlackCommandRoutesOptions> = async (
  app,
  options,
) => {
  ensureFormBodyParser(app);

  app.post(
    "/slack/commands/patch",
    { bodyLimit: SLACK_COMMAND_BODY_LIMIT_BYTES },
    async (request, reply) => {
      // Slack always posts form-urlencoded. Refuse JSON (and anything else) so
      // a captured signed body cannot be paired with forged fields.
      const contentType = request.headers["content-type"];
      if (
        typeof contentType !== "string" ||
        !contentType
          .toLowerCase()
          .startsWith("application/x-www-form-urlencoded")
      ) {
        return reply.status(415).send("unsupported media type");
      }

      const raw = request.body;
      if (typeof raw !== "string") {
        return reply.status(400).send("bad request");
      }
      // Every field comes from the raw bytes the signature covers.
      const fields = Object.fromEntries(new URLSearchParams(raw).entries());

      // Slack sends ssl_check=1 when saving a slash-command Request URL.
      if (fields.ssl_check === "1") {
        return reply.status(200).send();
      }

      const {
        appDeploymentsListHandler,
        findConnectionBySlackAppId,
        releaseListHandler,
        teamAppsListHandler,
      } = options;
      if (
        appDeploymentsListHandler === undefined ||
        findConnectionBySlackAppId === undefined ||
        releaseListHandler === undefined ||
        teamAppsListHandler === undefined
      ) {
        return reply.status(503).send("slack command not available");
      }

      const signature = singleHeader(request.headers["x-slack-signature"]);
      const timestamp = singleHeader(request.headers["x-slack-request-timestamp"]);
      const appId = fields.api_app_id;
      // Cheap shape checks first, so unsigned traffic never reaches the database.
      if (
        signature === undefined ||
        !SLACK_SIGNATURE_PATTERN.test(signature) ||
        !isFreshSlackTimestamp(timestamp) ||
        appId === undefined ||
        !SLACK_APP_ID_PATTERN.test(appId)
      ) {
        return rejectSignature(reply);
      }

      const found = await findConnectionBySlackAppId(appId);
      if (
        found === null ||
        !verifySlackRequest({
          body: raw,
          signature,
          signingSecret: found.signingSecret,
          timestamp,
        }) ||
        (found.connection.slackTeamId !== null &&
          found.connection.slackTeamId !== fields.team_id)
      ) {
        return rejectSignature(reply);
      }

      // Ack within Slack's 3s window, then post the digest to response_url.
      reply.status(200).send();

      const responseUrl = checkResponseUrl(fields.response_url);
      if (responseUrl === null) {
        request.log.warn("slack /patch response_url is not a Slack hooks URL; nothing sent");
        return;
      }

      try {
        const text = await digestFromHandlers(
          { appDeploymentsListHandler, releaseListHandler, teamAppsListHandler },
          found.connection.teamId,
          new Date(),
        );
        const response = await postToResponseUrl(responseUrl, {
          response_type: "in_channel",
          text,
        });
        if (!response.ok) {
          request.log.error(
            { status: response.status },
            "slack response_url failed",
          );
        }
      } catch (error) {
        request.log.error({ err: error }, "slack /patch digest failed");
        await notifyFailure(request.log, responseUrl);
      }
    },
  );
};

function rejectSignature(reply: FastifyReply) {
  return reply.status(401).send("invalid signature");
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * A tenant admin picks the signing secret, so a signed body proves nothing
 * about `response_url`: only Slack's own hooks hosts are fetched.
 */
function checkResponseUrl(value: string | undefined): URL | null {
  if (value === undefined) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    !SLACK_RESPONSE_URL_HOSTS.has(url.hostname)
  ) {
    return null;
  }
  return url;
}

function postToResponseUrl(url: URL, body: Record<string, string>): Promise<Response> {
  return fetch(url, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json; charset=utf-8" },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(RESPONSE_URL_TIMEOUT_MS),
  });
}

async function notifyFailure(log: FastifyBaseLogger, url: URL): Promise<void> {
  try {
    await postToResponseUrl(url, {
      response_type: "ephemeral",
      text: "Couldn't read releases from Patch.",
    });
  } catch (error) {
    log.error({ err: error }, "slack ephemeral error reply failed");
  }
}

function ensureFormBodyParser(app: FastifyInstance): void {
  // Idempotent: Fastify throws if the same parser is registered twice on one
  // instance, and tests may build more than one app in-process.
  const key = "codemagicPatchSlackFormBodyParser";
  const decorated = app as FastifyInstance & Record<string, boolean | undefined>;
  if (decorated[key]) {
    return;
  }
  decorated[key] = true;
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, typeof body === "string" ? body : body.toString("utf8"));
    },
  );
}
