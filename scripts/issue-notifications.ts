import { Octokit } from "@octokit/rest"
import { type MessageCreateOptions, WebhookClient } from "discord.js"
import { getRepos } from "../lib/getRepos"

const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN })

const discordWebhook = new WebhookClient({
  url: process.env.ISSUES_DISCORD_WEBHOOK_URL || "",
})

interface Issue {
  number: number
  title: string
  html_url: string
  user: {
    login: string
  }
  created_at: string
  body?: string | null
  bountyAmount?: string | null
}

function extractBountyAmount(text?: string | null): string | null {
  if (!text) return null

  const bountyCommandMatch = text.match(/\/bounty\s+\$\s*([\d,.]+(?:\.\d+)?)/i)
  if (bountyCommandMatch) return `$${bountyCommandMatch[1]}`

  const algoraBountyMatch = text.match(
    /(?:💎\s*)?\$\s*([\d,.]+(?:\.\d+)?)\s+bounty/i,
  )
  if (algoraBountyMatch) return `$${algoraBountyMatch[1]}`

  return null
}

async function getIssueBountyAmount(
  owner: string,
  repo: string,
  issue: Issue,
): Promise<string | null> {
  const issueBodyBounty = extractBountyAmount(issue.body)
  if (issueBodyBounty) return issueBodyBounty

  const { data: comments } = await octokit.issues.listComments({
    owner,
    repo,
    issue_number: issue.number,
    per_page: 20,
  })

  for (const comment of comments) {
    const bountyAmount = extractBountyAmount(comment.body)
    if (bountyAmount) return bountyAmount
  }

  return null
}

async function getRecentIssues(repo: string): Promise<Issue[]> {
  const [owner, repoName] = repo.split("/")
  const sixtyMinutesAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()

  const { data } = await octokit.issues.listForRepo({
    owner,
    repo: repoName,
    state: "open",
    since: sixtyMinutesAgo,
    sort: "created",
    direction: "desc",
  })

  const recentIssues = data.filter(
    (issue) =>
      !issue.pull_request &&
      new Date(issue.created_at) >= new Date(sixtyMinutesAgo),
  ) as Issue[]

  return Promise.all(
    recentIssues.map(async (issue) => ({
      ...issue,
      bountyAmount: await getIssueBountyAmount(owner, repoName, issue),
    })),
  )
}

async function notifyDiscord(issues: Issue[], repo: string) {
  if (issues.length === 0) return

  const issueLines = issues
    .map((issue) => {
      const bountySuffix = issue.bountyAmount
        ? ` — bounty: ${issue.bountyAmount}`
        : ""
      return `• #${issue.number} ${issue.title}${bountySuffix} by ${issue.user.login} - <${issue.html_url}>`
    })
    .join("\n")
  const messageContent = `New issues in ${repo}:\n${issueLines}`

  const messageOptions: MessageCreateOptions = {
    content: messageContent,
    allowedMentions: { parse: [] }, // This prevents link previews
  }

  await discordWebhook.send(messageOptions)
}

async function main() {
  const repos = await getRepos()
  const allIssues: { [repo: string]: Issue[] } = {}

  for (const repo of repos) {
    console.log(`Checking issues for ${repo}`)
    const recentIssues = await getRecentIssues(repo)
    if (recentIssues.length > 0) {
      allIssues[repo] = recentIssues
    }
  }

  for (const [repo, issues] of Object.entries(allIssues)) {
    await notifyDiscord(issues, repo)
  }
}

main().catch(console.error)
