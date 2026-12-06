import { useMemo } from 'react'
import { CardSlot, useQuery } from 'switchboard'

type Tile = { id: string; component: string; props: string }

/** The cards modules place on `grid`, compact, each given `props` on top of its own: a host's extension point. */
export function GridTiles({ grid, props, id }: { grid: string; props: Record<string, unknown>; id: string }) {
  const tiles = useQuery<Tile>('ui.tiles', { grid })
  return tiles?.map(t => <GridTile key={t.id} tile={t} props={props} id={`${id}/${t.id}`} />)
}

function GridTile({ tile, props, id }: { tile: Tile; props: Record<string, unknown>; id: string }) {
  const merged = useMemo(() => ({ ...JSON.parse(tile.props || '{}'), ...props }), [tile.props, JSON.stringify(props)])
  return <CardSlot component={tile.component} props={merged} size="compact" id={id} />
}
