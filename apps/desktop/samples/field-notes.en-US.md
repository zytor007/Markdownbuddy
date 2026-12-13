# Morning bird notes

At seven the lakeside path was already stirring. We spent ten minutes each at the footbridge, the willows and the reed bed. The willows had the most sightings, with a flock of sparrows returning again and again to the same branches.

> This is an editable sample. Each sighting counts as one observation. An individual bird can appear more than once.

## Half an hour by the lake

In Read mode, click the Sightings column heading to compare the three stops. Click again for descending order and a third time for the original order. Sorting leaves the Markdown unchanged. Open the table menu to filter the records by location. To take the full table into a spreadsheet, choose Copy TSV and paste it into a sheet.

| Start | Location | Sightings | Field note |
| --- | --- | ---: | --- |
| 07:00 | Footbridge | 4 | An egret glided under the bridge |
| 07:10 | Willows | 7 | Sparrows kept returning to the branches |
| 07:20 | Reed bed | 3 | Waterbirds slipped in and out of sight |

## Plotting the counts

This chart uses the same sample counts as the table. Switch to Source to see the ECharts configuration and add `"name": "Sightings"` inside `yAxis`. Switch back to Read to check the label. If you change a count, update both the table and chart.

```echarts
{
  "xAxis": { "type": "category", "data": ["07:00", "07:10", "07:20"] },
  "yAxis": { "type": "value", "minInterval": 1 },
  "series": [{ "name": "Sightings", "type": "bar", "data": [4, 7, 3] }]
}
```

How many sightings did we average per ten-minute stop?

$$
\frac{4 + 7 + 3}{3} = \frac{14}{3} \approx 4.7
$$

We can also calculate the average in JavaScript.

```js
const sightings = [4, 7, 3];
const average = sightings.reduce((total, count) => total + count, 0) / sightings.length;
```

## Next time out

Repeat the route an hour later and compare where the birds gather. Spend the same amount of time at each stop so the counts stay comparable.

```mermaid
flowchart LR
  A[Footbridge] --> B[Willows]
  B --> C[Reed bed]
```

- [x] Record the time and sightings at each stop
- [ ] Note the weather and wind direction
- [ ] Compare the next walk with this one

Switch to Edit and add your own question to the checklist. Return to Read to check the layout, or choose Export to share the notes as a single HTML file. This sample lives in the application cache. Use New Markdown file to keep your own observations in a folder you choose.
