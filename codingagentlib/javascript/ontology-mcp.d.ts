import type { AgentOntology } from './ontology';

export interface OntologyMcpService {
  name: string;
  tools: Array<Record<string, unknown>>;
  resources: Array<Record<string, unknown>>;
  callTool(name: string, args?: Record<string, unknown>): Promise<AgentOntology | { conceptId: string; preferred: string; matched: string; definition: string } | null>;
  readResource(uri: string): Promise<AgentOntology>;
}

export declare function serveStdio(service: OntologyMcpService, options?: { input?: unknown; output?: unknown }): Promise<void>;
