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

const calcWaveDistanceByTable = (travelTime, isPWave, depth, time) => {
  if (depth < 0) depth = 0;
  if (time < 0) time = 0;
  const { depths, distances, p_times, s_times } = travelTime;
  const data = isPWave ? p_times : s_times;
  let i = 1;
  while (depths[i] < depth && i < depths.length - 1) i++;
  const k1 = depths[i] - depth;
  const k2 = depth - depths[i - 1];
  let time0 = (k1 * data[i - 1][0] + k2 * data[i][0]) / (k1 + k2);
  if (time <= time0) {
    return {
      reach: distances[0] === 0 && time0 > 0 ? time / time0 : 1,
      radius: distances[0],
    };
  }
  let j = 1;
  let time1 = (k1 * data[i - 1][j] + k2 * data[i][j]) / (k1 + k2);
  while (time1 < time && j < distances.length - 1) {
    time0 = time1;
    j++;
    time1 = (k1 * data[i - 1][j] + k2 * data[i][j]) / (k1 + k2);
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
  let i = 1;
  while (depths[i] < depth && i < depths.length - 1) i++;
  const k1 = depths[i] - depth;
  const k2 = depth - depths[i - 1];
  let j = 1;
  while (distances[j] < distance && j < distances.length - 1) j++;
  const time0 = (k1 * data[i - 1][j - 1] + k2 * data[i][j - 1]) / (k1 + k2);
  const time1 = (k1 * data[i - 1][j] + k2 * data[i][j]) / (k1 + k2);
  const k = (time1 - time0) / (distances[j] - distances[j - 1]);
  const b = time1 - k * distances[j];
  const time = k * distance + b;
  return time;
};
