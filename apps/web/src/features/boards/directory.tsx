"use client";

import { createContext, useContext, useId } from "react";
import { AppLink } from "@/components/shell/app-link";
import { NavigationIcon } from "@/components/shell/navigation-icons";
import { UiButton } from "@/components/ui/button";
import type { PagePayload } from "@/contracts/page";
import { boardPath, categories, useResource, type BoardList } from "./client";
import styles from "./sidebar.module.css";

export function useBoardDirectory(payload: PagePayload, active: boolean) {
  const { tenant, workspace, navigation } = payload.session;
  const href = navigation.find((entry) => entry.id === "boards-all")?.href;
  const list = useResource<BoardList>(
    active && href && tenant && workspace
      ? boardPath({ tenantId: tenant.id, workspaceId: workspace.id }, "dashboards")
      : undefined,
  );
  const requested =
    payload.page.section === "boards"
      ? new URL(payload.viewKey, "https://compass.local").searchParams.get("boardId")
      : null;
  const selected =
    payload.page.section === "boards" ? (requested ?? list.data?.items[0]?.id) : undefined;
  return { ...list, href, requested, selected };
}
type Directory = ReturnType<typeof useBoardDirectory>;
export const BoardDirectoryContext = createContext<Directory | null>(null);

export function useCurrentBoardDirectory() {
  const directory = useContext(BoardDirectoryContext);
  if (!directory) throw new Error("Board directory required");
  return directory;
}

export function BoardSidebar({
  directory,
  onSelectCurrent,
}: {
  directory: Directory;
  onSelectCurrent: () => void;
}) {
  const { data, error, reload, href, selected } = directory;
  const categoryId = useId();
  return (
    <nav aria-label="已发布看板" className={styles.directory}>
      {error ? (
        <div className={styles.feedback} role="alert">
          <p>{error}</p>
          <UiButton variant="secondary" onClick={reload}>
            重试
          </UiButton>
        </div>
      ) : !data ? (
        <p role="status" className={styles.feedback}>
          正在读取看板…
        </p>
      ) : !data.items.length ? (
        <p className={styles.feedback}>暂无已发布的看板</p>
      ) : (
        data.items.map((board) => (
          <AppLink
            key={board.id}
            href={`${href}?boardId=${board.id}`}
            className={styles.boardLink}
            aria-current={board.id === selected ? "page" : undefined}
            aria-label={board.title}
            aria-describedby={`${categoryId}-${board.id}`}
            title={board.title}
            onNavigate={board.id === directory.requested ? onSelectCurrent : undefined}
          >
            <NavigationIcon name="grid" size={16} />
            <span className={styles.entryText}>
              <span className={styles.entryTitle}>{board.title}</span>
              <span className={styles.category} id={`${categoryId}-${board.id}`}>
                {categories[board.category]}
              </span>
            </span>
          </AppLink>
        ))
      )}
    </nav>
  );
}
