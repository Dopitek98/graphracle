import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { CopilotClient } from "@microsoft/copilot-sdk";

dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });

// Empty or github.com signs in to github.com; otherwise a GitHub Enterprise Cloud host such as acme.ghe.com.
const githubHost = process.env.COPILOT_GITHUB_HOST?.trim();
const isGitHubDotCom =
  !githubHost || /^(https?:\/\/)?(www\.)?github\.com\/?$/i.test(githubHost);
const provider = isGitHubDotCom
  ? { kind: "gitHub", method: "device-code" }
  : { kind: "gitHubEnterpriseCloud", host: githubHost, method: "device-code" };

// One-time GitHub device-code sign-in for the Copilot runtime used by ChatCopilot.
const client = new CopilotClient({ mode: "coding-agent" });

try {
  await client.start();
  console.log(`Signing in to ${isGitHubDotCom ? "github.com" : githubHost}`);
  const { flowId } = await client.rpc.account.authenticate.begin(provider);

  let step = await client.rpc.account.authenticate.advance({ flowId });
  while (step.kind !== "completed" && step.kind !== "failed") {
    if (step.kind === "device-code") {
      console.log(`Open ${step.verificationUri} and enter code: ${step.userCode}`);
    } else if (step.kind === "open-url") {
      console.log(`Open ${step.url} to authorize Copilot`);
    } else if (step.kind === "plaintext-consent-required") {
      console.log("No OS keychain available; storing the token in plaintext Copilot config.");
      step = await client.rpc.account.authenticate.advance({ flowId, allowPlaintext: true });
      continue;
    }
    step = await client.rpc.account.authenticate.advance({ flowId });
  }

  if (step.kind === "failed") {
    throw new Error(`Copilot sign-in failed (${step.reason}): ${step.message}`);
  }
  console.log(`✅ Signed in to GitHub Copilot as ${step.account.login}`);
} catch (error) {
  console.error("❌ Error:", error);
  process.exitCode = 1;
} finally {
  await client.stop();
}
