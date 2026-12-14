# Morning bird notes

![Birds flying over a mountain lake at sunrise](lake.webp)

We set out at seven. A flock of sparrows kept returning to the same willow, so we counted sightings. Some birds may appear more than once.

## Three stops by the lake

| Time | Location | Sightings | Field notes |
| --- | --- | ---: | --- |
| 07:00 | Footbridge | 4 | An egret glides under the bridge |
| 07:10 | Willows | 7 | Sparrows return to the branches |
| 07:20 | Reed bed | 3 | Waterbirds forage in the reeds |

## Where were the birds?

We spent ten minutes at each stop. The willows accounted for exactly half of all sightings.

```echarts
{
  "color": ["#3975dc"],
  "xAxis": { "type": "category", "data": ["Footbridge", "Willows", "Reed bed"] },
  "yAxis": { "type": "value", "minInterval": 1 },
  "series": [{ "type": "bar", "data": [4, 7, 3], "barWidth": "36%", "itemStyle": { "borderRadius": [6, 6, 0, 0] } }]
}
```

$$
\frac{7}{4 + 7 + 3} = \frac{1}{2} = 50\%
$$

## Next time out

Walk the same route an hour later. Will the flock return to the same tree?

```mermaid
flowchart LR
  A[Footbridge] --> B[Willows] --> C[Reed bed]
```

- [x] Record the time and sightings at each stop
- [ ] Note the weather and wind direction
- [ ] Compare the two walks
