/**
 * The workbench store composition: one store over the boot session (the
 * clean empty document, or the demo plate when the session module's demo
 * flag is set) with the tools the document supports registered, plus the
 * provider wrapper the composed workbench pages mount. `../workbench-engine.tsx`
 * re-exports both — the pages keep importing them from the engine barrel.
 */

import { useState } from "react";
import type { ReactElement } from "react";
import {
  CadProvider,
  createCadStore,
  measureTool,
  registerTool,
  rotateTool,
  selectTool,
} from "@slopcad/cad-react";

import { workbenchSessionForBoot } from "../session";

/**
 * Creates the workbench store: one store over the boot session (the clean
 * empty document, or the demo plate when the session module's demo flag is
 * set) with the tools the document supports registered. Call ONCE above
 * the `CadProvider`.
 */
export function useWorkbenchStore() {
  const [store] = useState(() =>
    createCadStore({
      session: workbenchSessionForBoot(),
      tools: [
        registerTool(selectTool),
        registerTool(measureTool),
        registerTool(rotateTool),
      ],
    }),
  );
  return store;
}

/**
 * The provider wrapper both composed workbench pages mount: the store is
 * created once above the provider, exactly the Phase 15 page's structure.
 */
export function WorkbenchStoreProvider({
  children,
}: {
  readonly children: ReactElement;
}): ReactElement {
  const store = useWorkbenchStore();
  return <CadProvider store={store}>{children}</CadProvider>;
}
