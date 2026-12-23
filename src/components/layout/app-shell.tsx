import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  LayoutDashboard,
  FileBarChart,
  ListChecks,
  Wallet,
  Layers,
  BookOpen,
  Upload,
  Settings,
  LogOut,
  Plus,
  Building2,
  ChevronDown,
  ChartLine,
  TrendingUp,
  TrendingDown,
  Waves,
  Target,
  FileText,
  Sparkles,
  Activity,
  Gauge as GaugeIcon,
  Scale,
  HandCoins,
  Package,
  AlertTriangle,
  Menu,
  Database,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCompanyStore } from "@/stores/company-store";
import { supabase } from "@/integrations/supabase/client";
import { listMyCompanies, createCompany } from "@/features/companies/companies.functions";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

type NavItem = { to: string; label: string; icon: typeof ChartLine };
type NavGroup = { id: string; label: string; icon: typeof ChartLine; items: readonly NavItem[] };

const DASHBOARD = { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard };
const SETTINGS = { to: "/configuracoes", label: "Configurações", icon: Settings };
const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "financeiro", label: "Gestão financeira", icon: FileBarChart, items: [
      { to: "/dre", label: "DRE", icon: FileBarChart },
      { to: "/dre-auditoria", label: "Auditoria DRE", icon: AlertTriangle },
      { to: "/fluxo-caixa", label: "Fluxo de Caixa", icon: Waves },
      { to: "/receitas", label: "Receitas", icon: TrendingUp },
      { to: "/despesas", label: "Despesas", icon: TrendingDown },
      { to: "/lancamentos", label: "Lançamentos", icon: ListChecks },
      { to: "/centros-custos", label: "Centros de Custos", icon: Layers },
    ],
  },
  {
    id: "tesouraria", label: "Tesouraria e conciliação", icon: Wallet, items: [
      { to: "/contas", label: "Contas Bancárias", icon: Wallet },
      { to: "/reconciliacao", label: "Reconciliação", icon: Scale },
    ],
  },
  {
    id: "indicadores", label: "Indicadores e análises", icon: Activity, items: [
      { to: "/raio-x", label: "Raio-X Financeiro", icon: GaugeIcon },
      { to: "/metas", label: "Metas", icon: Target },
      { to: "/relatorios", label: "Relatórios", icon: FileText },
      { to: "/analises", label: "Análises", icon: Activity },
      { to: "/ia", label: "IA Financeira", icon: Sparkles },
    ],
  },
  {
    id: "comercial", label: "Comercial e estoque", icon: HandCoins, items: [
      { to: "/comercial", label: "Performance Comercial", icon: HandCoins },
      { to: "/vendas", label: "Vendas (PDF)", icon: FileText },
      { to: "/estoque", label: "Estoque", icon: Package },
    ],
  },
  {
    id: "dados", label: "Dados e integrações", icon: Database, items: [
      { to: "/cadastros", label: "Cadastros", icon: BookOpen },
      { to: "/importar", label: "Importar Planilha", icon: Upload },
      { to: "/importar-erp", label: "Importar PDF ERP", icon: FileText },
      { to: "/importar-vendas", label: "Importar Vendas (PDF)", icon: Upload },
      { to: "/mapeamentos-erp", label: "Mapeamentos ERP", icon: BookOpen },
    ],
  },
];

function isActive(path: string, to: string) {
  return path === to || path.startsWith(to + "/");
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  return (
    <div className="flex min-h-screen w-full bg-background">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-sidebar-border bg-sidebar lg:flex">
        <Sidebar path={path} />
      </aside>
      <main className="min-w-0 flex-1 lg:ml-60">
        <Topbar path={path} />
        <motion.div
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18 }}
          className="min-w-0 px-4 py-4 sm:px-6 lg:py-5 xl:px-8"
        >
          {children}
        </motion.div>
      </main>
    </div>
  );
}

function Sidebar({ path, onNavigate }: { path: string; onNavigate?: () => void }) {
  const activeGroup = NAV_GROUPS.find((group) => group.items.some((item) => isActive(path, item.to)))?.id;
  const [expanded, setExpanded] = useState<string | undefined>(activeGroup);
  const id = useId();
  useEffect(() => setExpanded(activeGroup), [path, activeGroup]);

  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <ChartLine className="h-5 w-5" />
        </div>
        <div>
          <p className="text-sm font-bold leading-tight">Finance Vision</p>
          <p className="text-[11px] text-muted-foreground">Pro</p>
        </div>
      </div>
      <nav aria-label="Menu principal" className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
        <NavLink item={DASHBOARD} active={isActive(path, DASHBOARD.to)} onNavigate={onNavigate} />
        <div className="my-2 border-t border-sidebar-border" />
        {NAV_GROUPS.map((group) => {
          const open = expanded === group.id;
          const current = activeGroup === group.id;
          const sectionId = id + "-" + group.id;
          return (
            <div key={group.id}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={sectionId}
                onClick={() => setExpanded(open ? undefined : group.id)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors",
                  current ? "text-foreground" : "text-muted-foreground hover:bg-sidebar-accent/40 hover:text-sidebar-foreground",
                )}
              >
                <group.icon className={cn("h-4 w-4 shrink-0", current && "text-primary")} />
                <span className="flex-1 leading-snug">{group.label}</span>
                {current && !open && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 opacity-70 transition-transform", open && "rotate-180")} />
              </button>
              <div id={sectionId} hidden={!open} className="ml-4 space-y-0.5 border-l border-sidebar-border pl-2">
                {group.items.map((item) => (
                  <NavLink key={item.to} item={item} active={isActive(path, item.to)} onNavigate={onNavigate} />
                ))}
              </div>
            </div>
          );
        })}
        <div className="my-2 border-t border-sidebar-border" />
        <NavLink item={SETTINGS} active={isActive(path, SETTINGS.to)} onNavigate={onNavigate} />
      </nav>
      <div className="shrink-0 border-t border-sidebar-border p-2.5">
        <UserMenu />
      </div>
    </>
  );
}

function NavLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate?: () => void }) {
  return (
    <Link
      to={item.to as never}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] leading-snug transition-colors",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/40 hover:text-sidebar-foreground",
      )}
    >
      <item.icon className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{item.label}</span>
      {active && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
    </Link>
  );
}

function Topbar({ path }: { path: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [path]);
  const group = NAV_GROUPS.find((group) => group.items.some((item) => isActive(path, item.to)));
  const selected = group?.items.find((item) => isActive(path, item.to));
  return (
    <header className="sticky top-0 z-30 flex h-14 min-w-0 items-center justify-between gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md sm:px-6 xl:px-8">
      <div className="flex min-w-0 items-center gap-2">
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="shrink-0 lg:hidden" aria-label="Abrir menu">
              <Menu className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="flex w-72 flex-col gap-0 border-sidebar-border bg-sidebar p-0" aria-describedby={undefined}>
            <SheetTitle className="sr-only">Menu de navegação</SheetTitle>
            <Sidebar path={path} onNavigate={() => setMenuOpen(false)} />
          </SheetContent>
        </Sheet>
        <CompanySwitcher />
        {group && selected && <div className="hidden min-w-0 items-center gap-2 border-l border-border pl-3 text-xs xl:flex">
          <span className="truncate text-muted-foreground">{group.label}</span>
          <span className="text-muted-foreground">/</span>
          <span className="truncate font-medium">{selected.label}</span>
        </div>}
      </div>
      <div className="hidden shrink-0 text-xs text-muted-foreground numeric md:block">
        {new Date().toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        })}
      </div>
    </header>
  );
}

function CompanySwitcher() {
  const fetchCompanies = useServerFn(listMyCompanies);
  const { data, isLoading } = useQuery({
    queryKey: ["companies"],
    queryFn: () => fetchCompanies(),
  });
  const { activeCompanyId, setActiveCompanyId } = useCompanyStore();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!data?.length) return;
    if (!activeCompanyId || !data.find((c) => c.id === activeCompanyId)) {
      setActiveCompanyId(data[0].id);
    }
  }, [data, activeCompanyId, setActiveCompanyId]);

  const active = data?.find((c) => c.id === activeCompanyId);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="min-w-0 gap-2">
            <Building2 className="h-4 w-4 shrink-0" />
            <span className="max-w-[min(44vw,18rem)] truncate">{isLoading ? "Carregando…" : (active?.name ?? "Selecione")}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>Minhas empresas</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {(data ?? []).map((c) => (
            <DropdownMenuItem
              key={c.id}
              onSelect={() => {
                setActiveCompanyId(c.id);
                queryClient.invalidateQueries();
              }}
            >
              <Building2 className="mr-2 h-4 w-4" />
              {c.name}
              <span className="ml-auto text-xs text-muted-foreground">{c.role}</span>
            </DropdownMenuItem>
          ))}
          {data && data.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">Nenhuma empresa ainda.</p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <NewCompanyDialog />
    </div>
  );
}

function NewCompanyDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const create = useServerFn(createCompany);
  const queryClient = useQueryClient();
  const { setActiveCompanyId } = useCompanyStore();
  const mutation = useMutation({
    mutationFn: (n: string) => create({ data: { name: n } }),
    onSuccess: (company) => {
      toast.success("Empresa criada!");
      setActiveCompanyId(company.id);
      queryClient.invalidateQueries();
      setOpen(false);
      setName("");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Erro"),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="icon" variant="outline" aria-label="Nova empresa">
          <Plus className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova empresa</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            mutation.mutate(name.trim());
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="company-name">Nome da empresa</Label>
            <Input
              id="company-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Auto Center Silva"
              autoFocus
            />
          </div>
          <Button type="submit" className="w-full" disabled={mutation.isPending}>
            {mutation.isPending ? "Criando…" : "Criar empresa"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UserMenu() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string>("");
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ""));
  }, []);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-sidebar-accent/40">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
            {email.slice(0, 1).toUpperCase() || "U"}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium">{email || "Usuário"}</p>
            <p className="truncate text-[10px] text-muted-foreground">Conta</p>
          </div>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            await queryClient.cancelQueries();
            queryClient.clear();
            await supabase.auth.signOut();
            navigate({ to: "/auth", replace: true });
          }}
        >
          <LogOut className="mr-2 h-4 w-4" /> Sair
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

