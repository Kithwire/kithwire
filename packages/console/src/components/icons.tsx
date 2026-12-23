import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  LayoutDashboard,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Copy,
  FileText,
  KeyRound,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sun,
  Users,
  Webhook,
  X,
} from "lucide-react";
import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

type IconProps = SVGProps<SVGSVGElement>;

export function KithwireMark({ className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("size-8 shrink-0 rounded-[28%] shadow-action", className)}
      {...props}
    >
      <rect width="32" height="32" rx="9" className="fill-primary" />
      <g className="fill-primary-foreground">
        <circle cx="9" cy="8.5" r="3.5" />
        <path d="M6 26v-5a8 8 0 0 1 8-8c4 0 6-3 6-7h6c0 5-2 8-5 10 3 2 5 5 5 10h-6c0-4-2-7-6-7a2 2 0 0 0-2 2v5Z" />
      </g>
    </svg>
  );
}

export const AppsIcon = LayoutGrid;
export const OverviewIcon = LayoutDashboard;
export const OpenIcon = ArrowUpRight;
export const CalendarIcon = CalendarDays;
export const KeyIcon = KeyRound;
export const WebhookIcon = Webhook;
export const PushIcon = Bell;
export const UsersIcon = Users;
export const ChannelsIcon = MessageSquare;
export const AuditIcon = FileText;
export const ShieldIcon = Shield;
export const CopyIcon = Copy;
export const CheckIcon = Check;
export const CloseIcon = X;
export const MenuIcon = Menu;
export const SunIcon = Sun;
export const MoonIcon = Moon;
export const MonitorIcon = Monitor;
export const RefreshIcon = RefreshCw;
export const SearchIcon = Search;
export const ArrowLeftIcon = ArrowLeft;
export const SignOutIcon = LogOut;
export const MoreHorizontalIcon = MoreHorizontal;
export const ChevronDownIcon = ChevronDown;
export const ChevronRightIcon = ChevronRight;
export const ChevronsUpDownIcon = ChevronsUpDown;
export const PlusIcon = Plus;
export const CodeIcon = Code2;
