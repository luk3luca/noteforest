import { memo, useMemo } from 'react';
import { CONTINUOUS_EDGE_STYLE, type SharedEdgeStyle } from '@noteforest/layout';
import type { Rect } from '../../lib/geometry';
import {
  routeBelowStackGroup,
  routeRightChildren,
  type RoutedEdge,
  type RoutedTrunk,
} from '../../lib/edge-routing';
import { routeReferenceEdge } from '../../lib/reference-routing';
import type { EdgeKind, EdgePlacement, ReferenceEdgePair } from '../../lib/tree';
import { recordPerf } from '../../lib/perf';

export interface EdgeDescriptor {
  id: string;
  parentId: string;
  childId: string;
  index: number;
  count: number;
  kind: EdgeKind;
  placement: EdgePlacement;
  anchorId?: string;
}

export type ReferenceEdgeDescriptor = ReferenceEdgePair;

interface EdgeLayerProps {
  edges: readonly EdgeDescriptor[];
  referenceEdges?: readonly ReferenceEdgeDescriptor[];
  rects: ReadonlyMap<string, Rect>;
  /** Resolved Continuous edge style (R6); defaults to the canvas contract. */
  edgeStyle?: SharedEdgeStyle;
  onEdgeClick?: (childId: string, anchor: { x: number; y: number }) => void;
  onTrunkClick?: (parentId: string) => void;
  onReferenceEdgeClick?: (targetId: string) => void;
}

interface RoutedGroupResult {
  edges: RoutedEdge[];
  trunks: RoutedTrunk[];
}

export const EdgeLayer = memo(function EdgeLayer({ edges, referenceEdges = [], rects, edgeStyle = CONTINUOUS_EDGE_STYLE, onEdgeClick, onTrunkClick, onReferenceEdgeClick }: EdgeLayerProps): JSX.Element {

  const routed = useMemo(() => {
    const started = performance.now();
    const grouped = new Map<
      string,
      {
        parent: Rect;
        below: Array<{ id: string; rect: Rect }>;
        right: Array<{ id: string; rect: Rect }>;
      }
    >();
    for (const edge of edges) {
      const parent = rects.get(edge.parentId);
      const child = rects.get(edge.childId);
      if (parent === undefined || child === undefined) continue;
      let group = grouped.get(edge.parentId);
      if (group === undefined) {
        group = { parent, below: [], right: [] };
        grouped.set(edge.parentId, group);
      }
      // Placement comes from the same projection that builds the editor, not
      // from the measured kind: a callout and a wrapped direct child share the
      // one below-stack trunk.
      if (edge.placement === 'below') group.below.push({ id: edge.id, rect: child });
      else group.right.push({ id: edge.id, rect: child });
    }
    const result = new Map<string, RoutedGroupResult>();
    for (const [parentId, group] of grouped) {
      const edgesOut: RoutedEdge[] = [];
      const trunks: RoutedTrunk[] = [];
      if (group.below.length > 0) {
        const below = routeBelowStackGroup({
          parentId,
          parent: group.parent,
          children: group.below,
          options: { style: edgeStyle },
        });
        edgesOut.push(...below.edges);
        trunks.push(...below.trunks);
      }
      if (group.right.length > 0) {
        const right = routeRightChildren({
          parentId,
          parent: group.parent,
          children: group.right,
          options: { style: edgeStyle },
        });
        edgesOut.push(...right.edges);
        trunks.push(...right.trunks);
      }
      result.set(parentId, { edges: edgesOut, trunks });
    }
    recordPerf('edge', performance.now() - started);
    return result;
  }, [edges, rects, edgeStyle]);

  const groupedEdges = useMemo(() => {
    const byParent = new Map<string, RoutedGroupResult>();
    for (const edge of edges) {
      const group = routed.get(edge.parentId);
      if (group !== undefined) byParent.set(edge.parentId, group);
    }
    return byParent;
  }, [edges, routed]);

  const routedById = useMemo(() => {
    const byId = new Map<string, RoutedEdge>();
    for (const group of routed.values()) {
      for (const edge of group.edges) byId.set(edge.id, edge);
    }
    return byId;
  }, [routed]);

  // Reference edges are routed after node placement and never share the
  // primary trunk. A two-way pair gets symmetric lane offsets so both dashed
  // curves stay visible instead of painting on top of each other.
  const referenceRoutes = useMemo(() => {
    const started = performance.now();
    const totals = new Map<string, number>();
    for (const edge of referenceEdges) {
      if (!rects.has(edge.sourceId) || !rects.has(edge.targetId)) continue;
      const key = [edge.sourceId, edge.targetId].sort().join('\u0000');
      totals.set(key, (totals.get(key) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    const routes: Array<{
      edge: ReferenceEdgeDescriptor;
      path: string;
      arrowPath: string;
    }> = [];
    for (const edge of referenceEdges) {
      const source = rects.get(edge.sourceId);
      const target = rects.get(edge.targetId);
      if (source === undefined || target === undefined) continue;
      const key = [edge.sourceId, edge.targetId].sort().join('\u0000');
      const index = seen.get(key) ?? 0;
      seen.set(key, index + 1);
      const total = totals.get(key) ?? 1;
      const lane = total > 1 ? (index - (total - 1) / 2) * 14 : 0;
      const route = routeReferenceEdge(source, target, { lane });
      routes.push({
        edge,
        path: route.path,
        arrowPath: route.arrowPath,
        });
    }
    recordPerf('edge', performance.now() - started);
    return routes;
  }, [referenceEdges, rects]);

  return (
    <svg className="nf-edge-layer" aria-hidden="true" focusable="false">
      <g>
        {[...groupedEdges.entries()].flatMap(([parentId, group]) =>
          group.trunks.map((trunk) => {
            return (
              <g key={`${parentId}:${trunk.id}`}>
                <path
                  d={trunk.path}
                  className="nf-edge-trunk"
                  data-trunk-id={trunk.id}
                  data-trunk-kind={trunk.kind}
                  data-trunk-placement={trunk.placement}
                  data-trunk-parent={parentId}
                  data-parent-id={parentId}
                  fill="none"
                />
                {onTrunkClick === undefined ? null : (
                  <path
                    d={trunk.path}
                    className="nf-edge-trunk-hit"
                    data-trunk-hit={parentId}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    vectorEffect="non-scaling-stroke"
                    onClick={(event) => {
                      event.stopPropagation();
                      onTrunkClick(parentId);
                    }}
                  />
                )}
              </g>
            );
          }),
        )}
      </g>
      <g>
        {edges.map((descriptor) => {
          const edge = routedById.get(descriptor.id);
          if (edge === undefined) return null;
          return (
            <g
              key={descriptor.id}
              data-edge-id={descriptor.id}
              data-parent-id={descriptor.parentId}
              data-child-id={descriptor.childId}
              data-edge-kind={descriptor.kind}
              data-anchor-id={descriptor.anchorId ?? undefined}
              data-placement={edge.placement}
            >
              <path
                d={edge.path}
                className={`nf-edge-path${edge.defect ? ' nf-edge-defect' : ''}`}
                data-edge-path="true"
                vectorEffect="non-scaling-stroke"
                fill="none"
              />
              <path
                d={edge.arrow.path}
                className={`nf-edge-arrow${edge.defect ? ' nf-edge-defect' : ''}`}
                data-edge-arrow="true"
                data-arrow="true"
                data-arrow-direction={edge.arrow.direction}
                fillRule="nonzero"
              />
              {onEdgeClick === undefined ? null : (
                <path
                  d={edge.path}
                  className="nf-edge-hit"
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  vectorEffect="non-scaling-stroke"
                  onClick={(event) => {
                    onEdgeClick(descriptor.childId, { x: event.clientX, y: event.clientY });
                  }}
                />
              )}
            </g>
          );
        })}
      </g>
      <g className="nf-reference-edge-layer">
        {referenceRoutes.map(({ edge, path, arrowPath }) => (
          <g
            key={edge.id}
            data-reference-edge-id={edge.id}
            data-reference-source={edge.sourceId}
            data-reference-target={edge.targetId}
            data-reference-anchor-id={edge.anchorId ?? undefined}
          >
            <path
              d={path}
              className="nf-edge-reference"
              data-reference-path="true"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
            <path
              d={arrowPath}
              className="nf-edge-reference-arrow"
              data-reference-path="true"
              data-reference-arrow="open"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
            {onReferenceEdgeClick === undefined ? null : (
              <path
                d={path}
                className="nf-edge-reference-hit"
                fill="none"
                stroke="transparent"
                strokeWidth={12}
                vectorEffect="non-scaling-stroke"
                onClick={(event) => {
                  event.stopPropagation();
                  onReferenceEdgeClick(edge.targetId);
                }}
              />
            )}
          </g>
        ))}
      </g>
    </svg>
  );
});
