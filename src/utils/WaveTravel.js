import travelTimes from './TravelTimes.js'

const nearTravelTimeMaxDistance = travelTimes.jma2001.distances.at(-1)

export const selectTravelTimeTable = distance =>
    distance <= nearTravelTimeMaxDistance ? travelTimes.jma2001 : travelTimes.jb

export const calcWaveDistance = (isPWave, depth, time) => {
    const near = calcWaveDistanceByTable(travelTimes.jma2001, isPWave, depth, time)
    if(near.radius <= nearTravelTimeMaxDistance) return near
    return calcWaveDistanceByTable(travelTimes.jb, isPWave, depth, time)
}

export const calcReachTime = (isPWave, depth, distance) =>
    calcReachTimeByTable(selectTravelTimeTable(distance), isPWave, depth, distance)

const upperDepthIndex = (depths, depth) => {
    let i = 1
    while(i < depths.length - 1 && depths[i] < depth) i++
    return i
}

const timeAtDepth = (data, i, j, k1, k2) =>
    (k1 * data[i - 1][j] + k2 * data[i][j]) / (k1 + k2)

export const getTravelTimeNodes = (table, depth) => {
    const { depths, distances, p_times, s_times } = table
    depth = Math.max(0, depth)
    const i = upperDepthIndex(depths, depth)
    const k1 = depths[i] - depth
    const k2 = depth - depths[i - 1]
    const times = data => {
        if(k1 === 0) return data[i]
        if(k2 === 0) return data[i - 1]
        const row = new Float64Array(distances.length)
        for(let j = 0; j < row.length; j++) row[j] = timeAtDepth(data, i, j, k1, k2)
        return row
    }
    return { distances, pTimes: times(p_times), sTimes: times(s_times) }
}

const calcWaveDistanceByTable = (travelTime, isPWave, depth, time) => {
  if (depth < 0) depth = 0;
  if (time < 0) time = 0;
  const { depths, distances, p_times, s_times } = travelTime;
  const data = isPWave ? p_times : s_times;
  const i = upperDepthIndex(depths, depth);
  const k1 = depths[i] - depth;
  const k2 = depth - depths[i - 1];
  let time0 = timeAtDepth(data, i, 0, k1, k2);
  if (time <= time0) {
    return {
      reach: distances[0] === 0 && time0 > 0 ? time / time0 : 1,
      radius: distances[0],
    };
  }
  let j = 1;
  let time1 = timeAtDepth(data, i, j, k1, k2);
  while (time1 < time && j < distances.length - 1) {
    time0 = time1;
    j++;
    time1 = timeAtDepth(data, i, j, k1, k2);
  }
  const k = (distances[j] - distances[j - 1]) / (time1 - time0);
  const b = distances[j] - k * time1;
  const distance = k * time + b;
  return { reach: 1, radius: distance };
};
export const calcReachTimeByTable = (travelTime, isPWave, depth, distance) => {
  if (depth < 0) depth = 0;
  if (distance < 0) distance = 0;
  const { depths, distances, p_times, s_times } = travelTime;
  const data = isPWave ? p_times : s_times;
  const i = upperDepthIndex(depths, depth);
  const k1 = depths[i] - depth;
  const k2 = depth - depths[i - 1];
  let j = 1;
  while (distances[j] < distance && j < distances.length - 1) j++;
  const time0 = timeAtDepth(data, i, j - 1, k1, k2);
  const time1 = timeAtDepth(data, i, j, k1, k2);
  const k = (time1 - time0) / (distances[j] - distances[j - 1]);
  const b = time1 - k * distances[j];
  const time = k * distance + b;
  return time;
};
