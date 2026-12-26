import {
  Crosshair, Code2, Palette, FlaskConical, Briefcase, Rocket,
  BarChart2, Bot, Shield, Building2, TestTube2, FileText,
  Sparkles, BrainCircuit, Github, Zap,
  TrendingUp, Search, Users, Scale, DollarSign,
  Pen, Presentation, PieChart, Globe, Layers,
  Microscope, LayoutTemplate, Wrench, Target,
} from 'lucide-react';

export const CLI_AGENTS = [
  { 
    id: 'gemini',      
    name: 'Gemini',      
    icon: Sparkles,    
    color: '#4285F4', 
    binary: 'gemini',   
    description: 'Google Gemini CLI',            
    tier: 'free',
    usagePolicy: 'free-tier-quota',
    models: []
  },
  {
    id: 'codex',
    name: 'Codex',
    icon: Code2,
    color: '#10B981',
    binary: 'codex',
    description: 'OpenAI Codex CLI',
    tier: 'freemium',
    usagePolicy: 'plan-quota',
    models: []
  },
  { 
    id: 'copilot',     
    name: 'Copilot',     
    icon: Github,      
    color: '#6E40C9', 
    binary: 'copilot',
    description: 'GitHub workflow lane (PRs, issues, shell and repo actions)',           
    tier: 'freemium',
    usagePolicy: 'plan-quota',
    models: []
  },
  { id: 'claude-code', name: 'Claude Code', icon: BrainCircuit,color: '#D97706', binary: 'claude',   description: 'Anthropic Claude CLI', tier: 'premium' },
  { id: 'kiro',        name: 'Kiro',        icon: Zap,         color: '#F59E0B', binary: 'kiro-cli', description: 'AWS Kiro AI agent', tier: 'premium' },
];

export const SPECIALISTS = [
  { id: 'auto',            name: 'Auto',          icon: Crosshair,     color: '#A855F7', desc: 'Pick a ready agent locally',          category: 'all',      temperature: 0.7, maxTokens: 4096 },
  { id: 'dev',             name: 'Developer',     icon: Code2,         color: '#3B82F6', desc: 'Code, debug, APIs',                category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'architect',       name: 'Architect',     icon: Building2,     color: '#F59E0B', desc: 'System design & architecture',     category: 'dev',      temperature: 0.4, maxTokens: 8192 },
  { id: 'ai-engineer',     name: 'AI Engineer',   icon: Bot,           color: '#6366F1', desc: 'LLMs, RAG, agent pipelines',       category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'devops',          name: 'DevOps',        icon: Rocket,        color: '#F97316', desc: 'Deploy, infra, CI/CD',             category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'security',        name: 'Security',      icon: Shield,        color: '#EF4444', desc: 'Threat models, auth, CVEs',        category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'mobile-dev',      name: 'Mobile Dev',    icon: Layers,        color: '#14B8A6', desc: 'React Native, Swift, Flutter',     category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'qa',              name: 'QA',            icon: TestTube2,     color: '#84CC16', desc: 'Testing, coverage, e2e',           category: 'dev',      temperature: 0.3, maxTokens: 8192 },
  { id: 'designer',        name: 'Designer',      icon: Palette,       color: '#8B5CF6', desc: 'UI/UX, brand, visual design',      category: 'design',   temperature: 0.7, maxTokens: 4096 },
  { id: 'ux-designer',     name: 'UX',            icon: LayoutTemplate,color: '#EC4899', desc: 'User research, flows, wireframes', category: 'design',   temperature: 0.7, maxTokens: 4096 },
  { id: 'design-thinking-coach', name: 'Nidhi (Design)', icon: BrainCircuit, color: '#EC4899', desc: 'Human-centered design expert', category: 'design',   temperature: 0.7, maxTokens: 4096 },
  { id: 'brand-chef',      name: 'Brand',         icon: Pen,           color: '#F43F5E', desc: 'Brand identity & voice',           category: 'design',   temperature: 0.7, maxTokens: 4096 },
  { id: 'ui-builder',      name: 'UI Builder',    icon: Layers,        color: '#7C3AED', desc: 'Components, design systems',       category: 'design',   temperature: 0.7, maxTokens: 4096 },
  { id: 'svgart',          name: 'SVG Artist',    icon: Palette,       color: '#8B5CF6', desc: 'SVG & CSS art generator',          category: 'design',   temperature: 0.8, maxTokens: 4096 },
  { id: 'researcher',      name: 'Researcher',    icon: FlaskConical,  color: '#06B6D4', desc: 'Market research, data, insights',  category: 'research', temperature: 0.5, maxTokens: 6144 },
  { id: 'analyst',         name: 'Analyst',       icon: BarChart2,     color: '#3B82F6', desc: 'Data analysis, metrics',           category: 'research', temperature: 0.3, maxTokens: 6144 },
  { id: 'datascientist',   name: 'Data Scientist',icon: PieChart,      color: '#10B981', desc: 'ML, stats, visualizations',        category: 'research', temperature: 0.3, maxTokens: 6144 },
  { id: 'product-analyst', name: 'Product Analyst',icon: Microscope,   color: '#F59E0B', desc: 'Product metrics, funnels',         category: 'research', temperature: 0.5, maxTokens: 6144 },
  { id: 'domain-scout',    name: 'Domain Scout',  icon: Globe,         color: '#6366F1', desc: 'Competitive landscape research',   category: 'research', temperature: 0.5, maxTokens: 6144 },
  { id: 'review-miner',    name: 'Review Miner',  icon: Search,        color: '#3B82F6', desc: 'Extract pain points from reviews', category: 'research', temperature: 0.4, maxTokens: 6144 },
  { id: 'strategist',      name: 'Strategist',    icon: Briefcase,     color: '#0EA5E9', desc: 'Business, GTM, roadmap',           category: 'strategy', temperature: 0.6, maxTokens: 6144 },
  { id: 'pm',              name: 'Product Manager',icon: Target,       color: '#A855F7', desc: 'Specs, backlogs, roadmaps',        category: 'strategy', temperature: 0.5, maxTokens: 6144 },
  { id: 'innovator',       name: 'Innovator',     icon: Sparkles,      color: '#F59E0B', desc: 'Ideas, brainstorming, pivots',     category: 'strategy', temperature: 0.9, maxTokens: 4096 },
  { id: 'brainstorm',      name: 'Brainstormer',  icon: Zap,           color: '#F59E0B', desc: 'Ideation facilitator',            category: 'strategy', temperature: 0.9, maxTokens: 4096 },
  { id: 'planner',         name: 'Planner',       icon: FileText,      color: '#64748B', desc: 'Sprint planning, milestones',      category: 'strategy', temperature: 0.4, maxTokens: 6144 },
  { id: 'scrum',           name: 'Scrum Master',  icon: Users,         color: '#64748B', desc: 'Certified Scrum Master',           category: 'strategy', temperature: 0.5, maxTokens: 6144 },
  { id: 'growth-hacker',   name: 'Growth',        icon: TrendingUp,    color: '#22C55E', desc: 'Growth loops, acquisition, SEO',  category: 'strategy', temperature: 0.7, maxTokens: 6144 },
  { id: 'contentwriter',   name: 'Content Writer',icon: Pen,           color: '#F43F5E', desc: 'Blog, copy, social media',         category: 'content',  temperature: 0.8, maxTokens: 4096 },
  { id: 'techwriter',      name: 'Tech Writer',   icon: FileText,      color: '#8B5CF6', desc: 'Docs, READMEs, changelogs',        category: 'content',  temperature: 0.4, maxTokens: 6144 },
  { id: 'presenter',       name: 'Presenter',     icon: Presentation,  color: '#0EA5E9', desc: 'Decks, pitches, demos',            category: 'content',  temperature: 0.7, maxTokens: 4096 },
  { id: 'storyteller',     name: 'Storyteller',   icon: Pen,           color: '#EC4899', desc: 'Narrative, brand story',           category: 'content',  temperature: 0.8, maxTokens: 4096 },
  { id: 'teacher',         name: 'Teacher',       icon: Microscope,    color: '#10B981', desc: 'Patient expert educator',          category: 'content',  temperature: 0.6, maxTokens: 6144 },
  { id: 'finance',         name: 'Finance',       icon: DollarSign,    color: '#10B981', desc: 'Unit economics, modeling, P&L',    category: 'business', temperature: 0.2, maxTokens: 6144 },
  { id: 'legal',           name: 'Legal',         icon: Scale,         color: '#64748B', desc: 'Contracts, compliance, ToS',       category: 'business', temperature: 0.2, maxTokens: 6144 },
  { id: 'cost-optimizer',  name: 'Cost Optimizer',icon: TrendingUp,    color: '#F97316', desc: 'Reduce cloud + AI spend',          category: 'business', temperature: 0.3, maxTokens: 6144 },
  { id: 'master',          name: 'Team Lead',     icon: Target,        color: '#F59E0B', desc: 'Master orchestrator',              category: 'all',      temperature: 0.5, maxTokens: 8192 },
  { id: 'orchestrator',    name: 'Orchestrator',  icon: Wrench,        color: '#8B5CF6', desc: 'Multi-agent workflows',            category: 'all',      temperature: 0.5, maxTokens: 8192 },
  { id: 'agent-builder',   name: 'Agent Builder', icon: Wrench,        color: '#6366F1', desc: 'Agent architecture specialist',    category: 'all',      temperature: 0.3, maxTokens: 8192 },
  { id: 'module-builder',  name: 'Module Builder',icon: Layers,        color: '#3B82F6', desc: 'Module architecture specialist',   category: 'all',      temperature: 0.3, maxTokens: 8192 },
  { id: 'workflow-builder',name: 'Workflow Builder',icon: TrendingUp,  color: '#22C55E', desc: 'Workflow design expert',           category: 'all',      temperature: 0.5, maxTokens: 8192 },
  { id: 'quick-flow',      name: 'Quick Flow',    icon: Zap,           color: '#F59E0B', desc: 'Rapid lean implementation',        category: 'all',      temperature: 0.6, maxTokens: 4096 },
  { id: 'admin',           name: 'Admin',         icon: Shield,        color: '#EF4444', desc: 'System management & analytics',    category: 'all',      temperature: 0.2, maxTokens: 8192 },
];

export const SPECIALIST_CATEGORIES = [
  { id: 'all',      label: 'All' },
  { id: 'dev',      label: 'Dev' },
  { id: 'design',   label: 'Design' },
  { id: 'research', label: 'Research' },
  { id: 'strategy', label: 'Strategy' },
  { id: 'content',  label: 'Content' },
  { id: 'business', label: 'Business' },
];

export const BUILD_MODES = [
  { id: 'quick',   label: 'Quick Build',   desc: 'Straight to code' },
  { id: 'planned', label: 'Planned Build', desc: 'Plan first, then code' },
  { id: 'chat',    label: 'Chat',          desc: 'Ask questions, brainstorm' },
];

export function getAgentById(id) {
  return CLI_AGENTS.find(a => a.id === id) || SPECIALISTS.find(a => a.id === id) || null;
}

// Agent capability descriptions for the UI
export const AGENT_INSTALL_GUIDES = {
  'gemini':      { cmd: 'npm install -g @google/gemini-cli', note: 'Run gemini and choose an authentication method.', url: 'https://github.com/google-gemini/gemini-cli' },
  'codex':       { cmd: 'npm install -g @openai/codex', note: 'Run codex login, then codex login status.', url: 'https://github.com/openai/codex' },
  'claude-code': { cmd: 'npm install -g @anthropic-ai/claude-code', note: 'Run claude auth login.', url: 'https://github.com/anthropics/claude-code' },
  'copilot':     { cmd: 'npm install -g @github/copilot', note: 'Run copilot login.', url: 'https://github.com/github/copilot-cli' },
  'kiro':        { cmd: 'brew install --cask kiro-cli', note: 'macOS/Linux - or: curl -fsSL https://cli.kiro.dev/install | bash', url: 'https://kiro.dev/cli/' },
};
