import { HelpCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

// 帮助本身没有业务动作：直接点按打开，不依赖 hover，也不触发相邻的表单控件。
export function HelpPopover({ text, label }: { text: ReactNode; label: string }) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <HelpCircle className="size-4" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverContent
                side="top"
                sideOffset={8}
                className="w-72 max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto whitespace-pre-line rounded-xl p-3 text-sm leading-relaxed wrap-anywhere"
            >
                {text}
            </PopoverContent>
        </Popover>
    );
}
