export interface OntologyTerm { id: string; preferred: string; aliases: string[]; definition: string; parentId?: string }
export interface AgentOntology { format: 'codingagentlib/agent-ontology-v1'; version: 1; terms: OntologyTerm[] }
export declare const FORMAT: AgentOntology['format'];
export declare const MAX_TERMS: number;
export declare function normalize(value: unknown): AgentOntology;
export declare function lookup(ontology: AgentOntology, query: string): OntologyTerm | null;
export declare function mapTerm(ontology: AgentOntology, query: string): { conceptId: string; preferred: string; matched: string; definition: string } | null;
export declare function mcpService(getOntology: () => AgentOntology | Promise<AgentOntology>): { name: string; tools: unknown[]; resources: unknown[]; callTool(name: string, args?: Record<string, unknown>): Promise<AgentOntology | ReturnType<typeof mapTerm>>; readResource(uri: string): Promise<AgentOntology> };
