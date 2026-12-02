import { MergeView } from '@codemirror/merge';
import { useEffect, useRef } from 'react';
import { editorSetup } from './codemirror';

interface Props {
  path: string;
  /** Left side */
  current: string;
  /** Right side */
  next: string;
}

/** Two versions of a file side by side, read-only, with the differences marked and unchanged stretches folded. */
export default function CompareView({ path, current, next }: Props) {
  const parent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const extensions = editorSetup(path, { readOnly: true });
    const view = new MergeView({
      a: { doc: current, extensions },
      b: { doc: next, extensions },
      parent: parent.current!,
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    return () => view.destroy();
  }, [path, current, next]);

  return <div ref={parent} className="compare" />;
}
