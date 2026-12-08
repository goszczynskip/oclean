// A category's kept owners, at its end: one greyed row, "Kept · 7", closed until clicked; inside,
// each owner locked with why (tree/TreeRow.tsx), nothing of them can be picked.
import { usePlugin } from "@opencode/plugin/gui";
import { For, Show } from "solid-js";
import type { Definition } from "../../definition.ts";
import { FigureWord } from "../../ui/Figure.tsx";
import { Icon } from "../../ui/host.tsx";
import { Row, Tree, TreeItem } from "../../ui/Row.tsx";
import { human } from "../../words.ts";
import { lockedCtx, type TreeCtx } from "./treeCtx.ts";
import { TreeRow } from "./TreeRow.tsx";
import type { CategoryTree } from "./types.ts";

// The toggle id of a category's Kept group.
export const keptGroupId = (tree: CategoryTree) => `kept:${tree.category}`;

export const KeptGroup = (props: { tree: CategoryTree; ctx: TreeCtx }) => {
  const ctx = usePlugin<Definition>();
  const id = () => keptGroupId(props.tree);
  const open = () => props.ctx.toggled.has(id());
  const toggle = () => props.ctx.onToggle(id());
  const locked = lockedCtx(props.ctx);
  const bytes = () => props.tree.kept.reduce((sum, owner) => sum + owner.bytes, 0);
  return (
    <Show when={props.tree.kept.length > 0}>
      <TreeItem>
        <Row
          tone="muted"
          chevron={{ open: open(), label: "Show what is kept", onToggle: toggle }}
          icon={<Icon name={ctx.icons.lock} size="small" class="mc-muted" />}
          title={<span class="mc-label">Kept · {props.tree.kept.length}</span>}
          onTitle={toggle}
          sub="Never removed: Ignore puts an owner here, Stop keeping takes it back"
          figure={<FigureWord sub="kept">{human(bytes())}</FigureWord>}
        />
        <Show when={open()}>
          <Tree>
            <For each={props.tree.kept}>
              {(owner) => <TreeRow node={owner} root={owner} ctx={locked} />}
            </For>
          </Tree>
        </Show>
      </TreeItem>
    </Show>
  );
};
