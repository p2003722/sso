'use client';

import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';

const HostCtx = createContext<HTMLElement | null>(null);
const PubCtx = createContext<Dispatch<SetStateAction<HTMLElement | null>> | null>(null);
const HeadCtx = createContext<HTMLElement | null>(null);
const HeadPubCtx = createContext<Dispatch<SetStateAction<HTMLElement | null>> | null>(null);

/**
 * 控制台页面上下文插槽：页头与右侧粘性模块轨通过 Portal 注入。
 */
export function ModulesProvider({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [head, setHead] = useState<HTMLElement | null>(null);
  return (
    <HeadCtx.Provider value={head}>
      <HeadPubCtx.Provider value={setHead}>
        <HostCtx.Provider value={host}>
          <PubCtx.Provider value={setHost}>{children}</PubCtx.Provider>
        </HostCtx.Provider>
      </HeadPubCtx.Provider>
    </HeadCtx.Provider>
  );
}

export function HeadSlot() {
  const setHead = useContext(HeadPubCtx);
  return (
    <div className="mb-4 empty:hidden md:mb-6">
      <div ref={setHead} className="empty:hidden" />
    </div>
  );
}

export function PageHeadPortal({ children }: { children: ReactNode }) {
  const host = useContext(HeadCtx);
  if (!host) return null;
  return createPortal(children, host);
}

export function ModulesSlot() {
  const setHost = useContext(PubCtx);
  return (
    <aside className="hidden min-w-0 xl:has-[.modules-sticky:not(:empty)]:block">
      <div ref={setHost} className="modules-sticky sticky top-20 flex flex-col gap-5 empty:hidden" />
    </aside>
  );
}

export function ModulesPortal({ children }: { children: ReactNode }) {
  const host = useContext(HostCtx);
  if (!host) return null;
  return createPortal(children, host);
}
