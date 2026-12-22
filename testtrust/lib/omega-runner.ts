import {
  runAgent,
  agent,
  defineTeam,
  runVerifiedTaskTree,
  defineWorkflow,
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  tool,
  EchoModelProvider,
  ProviderRegistry,
  toolStep,
  type AgentSpec,
  type OmegaAgentTool,
  type VerifiedTaskTreeOptions,
  type TreeResult,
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
    tools?: readonly OmegaAgentTool[];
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
  createTeam(
    agents: ReadonlyArray<{ id?: string; name: string; instructions: string; tools?: readonly OmegaAgentTool[] }>,
  ) {
    return defineTeam({
      name: 'TestTrust',
      agents: agents.map((a) => agent({ ...a, model: this.model })),
    });
  }

  /**
   * Create a verified task tree (Omega cookbook 50 pattern).
   * Passes only when the certify check passes and the reviewer gate allows.
   */
  createVerifiedTaskTree(
    options: Omit<VerifiedTaskTreeOptions, 'decompose' | 'maxAttemptsPerNode' | 'maxDepth' | 'concurrency'> & {
      goal?: string;
      decompose?: VerifiedTaskTreeOptions['decompose'];
      maxAttemptsPerNode?: number;
      maxDepth?: number;
      concurrency?: number;
    },
  ): Promise<TreeResult> {
    const { goal = 'verify fix', decompose, ...treeOptions } = options;
    return runVerifiedTaskTree(goal, {
      ...treeOptions,
      solve: options.solve,
      certify: options.certify,
      decompose: decompose ?? (async () => ({ subgoals: [] })),
      maxAttemptsPerNode: options.maxAttemptsPerNode ?? 3,
      maxDepth: options.maxDepth ?? 2,
      concurrency: options.concurrency ?? 2,
    });
  }

  /**
   * Create an Omega workflow runner with the configured tools and agents.
   */
  createWorkflowRunner(options: {
    dir: string;
    steps: Array<{ id: string; name: string; tool: string; args?: Record<string, unknown> }>;
    agentSpec?: AgentSpec;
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
    const providers = new ProviderRegistry();
    if (this.model === 'echo') providers.register(new EchoModelProvider());
    else throw new Error(`No model provider registered for ${this.model}`);
    const runtime = new OmegaRuntime({ tools, providers });
    return new AgentWorkflowRunner({ runtime, agents: options.agentSpec ? [options.agentSpec] : [], onEvent: this.onEvent });
  }
}
