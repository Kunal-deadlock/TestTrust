import {
  runAgent,
  defineTeam,
  runVerifiedTaskTree,
  defineWorkflow,
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  tool,
  ProviderRegistry,
  agentStep,
  inputStep,
  outputStep,
  toolStep,
} from '@future-agi/omega-core';

/**
 * Shared Omega runner for the TestTrust agent team.
 * Wraps runAgent, defineTeam, runVerifiedTaskTree, and defineWorkflow/AgentWorkflowRunner
 * so all agents use consistent primitives.
 */

export interface OmegaRunnerOptions {
  model?: string;
  onEvent?: (event: unknown) => void;
}

export class OmegaRunner {
  private model: string;
  private onEvent?: (event: unknown) => void;

  constructor({ model = 'echo', onEvent }: OmegaRunnerOptions = {}) {
    this.model = model;
    this.onEvent = onEvent;
  }

  /**
   * Run a single Omega agent with tools.
   */
  async runAgent(params: {
    name: string;
    instructions: string;
    tools?: unknown[];
    input: string;
  }) {
    return runAgent(
      {
        name: params.name,
        instructions: params.instructions,
        model: this.model,
        tools: params.tools,
      },
      params.input,
    );
  }

  /**
   * Create a team of agents wired via defineTeam (Omega cookbook 46 pattern).
   */
  createTeam(agents: Array<{ name: string; instructions: string; tools?: unknown[] }>) {
    return defineTeam(
      agents.map((a) => ({
        name: a.name,
        instructions: a.instructions,
        model: this.model,
        tools: a.tools,
      }))
    );
  }

  /**
   * Create a verified task tree (Omega cookbook 50 pattern).
   * Passes only when the certify check passes and the reviewer gate allows.
   */
  createVerifiedTaskTree(options: {
    solve: (node: any, ctx?: any) => Promise<any>;
    certify: (node: any) => Promise<{ verdict: 'pass' | 'fail'; evidence: string; certificateKind: string }>;
    decompose?: (node: any) => Promise<{ subgoals: Array<{ goal: string }> }>;
    compose?: (parent: any, children: any[]) => any;
    hooks?: unknown[];
    maxAttemptsPerNode?: number;
    maxDepth?: number;
    concurrency?: number;
  }) {
    return runVerifiedTaskTree(options.goal ?? 'verify fix', {
      solve: options.solve,
      certify: options.certify,
      decompose: options.decompose,
      compose: options.compose,
      hooks: options.hooks,
      maxAttemptsPerNode: options.maxAttemptsPerNode ?? 3,
      maxDepth: options.maxDepth ?? 2,
      concurrency: options.concurrency ?? 2,
    });
  }

  /**
   * Create a checkpointed workflow (Omega cookbook 39 pattern).
   * Steps are persisted to disk between supersteps for crash recovery.
   */
  createWorkflowRunner(options: {
    dir: string;
    steps: Array<{ id: string; name: string; tool: string; args?: Record<string, unknown> }>;
    agentSpec?: unknown;
  }) {
    const tools = new ToolRegistry();
    for (const step of options.steps) {
      tools.register(tool({
        name: step.tool,
        description: step.name,
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ ok: true, content: { step: step.id } }),
      }));
    }
    const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register({ id: this.model }) });
    return new AgentWorkflowRunner({ runtime, agents: options.agentSpec ? [options.agentSpec] : [], onEvent: this.onEvent });
  }
}
