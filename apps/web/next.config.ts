import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Next 16 writes AGENTS.md and CLAUDE.md into this folder on every dev start.
  // They are notes for AI tools, not part of the project, and they turn up as
  // untracked files every time anyone runs `pnpm dev`. Off.
  agentRules: false,
}

export default nextConfig
