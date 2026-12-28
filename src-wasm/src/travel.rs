use std::f64::consts::PI;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    // Distinct names prevent the linker from resolving these to Rust's libm.
    fn js_sin(x: f64) -> f64;
    fn js_cos(x: f64) -> f64;
    fn js_atan2(y: f64, x: f64) -> f64;
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub lat: f64,
    pub lng: f64,
}

impl Point {
    pub fn distance(self, other: Self) -> f64 {
        // Match Utils.calcDistanceKm, including order and rounding.
        let radians = |x: f64| x * PI / 180.0;
        let lat = radians(other.lat - self.lat) / 2.0;
        let lng = radians(other.lng - self.lng) / 2.0;
        let (a, b) = (radians(self.lat), radians(other.lat));
        #[cfg(target_arch = "wasm32")]
        // SAFETY: imports are pure Math functions on f64 values.
        let (x, y, c) = unsafe { (js_sin(lat), js_sin(lng), js_cos(a) * js_cos(b)) };
        #[cfg(not(target_arch = "wasm32"))]
        let (x, y, c) = (lat.sin(), lng.sin(), a.cos() * b.cos());
        let q = (x * x + c * (y * y)).clamp(0.0, 1.0);
        #[cfg(target_arch = "wasm32")]
        let angle = unsafe { js_atan2(q.sqrt(), (1.0 - q).sqrt()) };
        #[cfg(not(target_arch = "wasm32"))]
        let angle = q.sqrt().atan2((1.0 - q).sqrt());
        2.0 * 6371.0088 * angle
    }
}

pub struct Tables([Table; 2]);

struct Table {
    depths: Vec<f64>,
    distances: Vec<f64>,
    data: [Vec<f64>; 2],
}

impl Tables {
    pub fn read(data: &[f64]) -> Self {
        let mut data = data.iter().copied();
        let tables = Self(std::array::from_fn(|_| {
            let rows = data.next().unwrap() as usize;
            let cols = data.next().unwrap() as usize;
            assert!(rows >= 2 && cols >= 2 && rows * cols <= data.len() / 2);
            let mut take = |n| data.by_ref().take(n).collect::<Vec<_>>();
            Table {
                depths: take(rows),
                distances: take(cols),
                data: [take(rows * cols), take(rows * cols)],
            }
        }));
        assert_eq!(data.len(), 0);
        tables
    }

    // Select near/far by epicentral distance. Preserve WaveTravel.js extrapolation.
    pub fn times(&self, depth: f64, distance: f64) -> [f64; 2] {
        let near = &self.0[0];
        let table = if distance <= *near.distances.last().unwrap() {
            near
        } else {
            &self.0[1]
        };
        let (depth, distance) = (depth.max(0.0), distance.max(0.0));
        let upper = |xs: &[f64], x| xs.partition_point(|v| *v < x).clamp(1, xs.len() - 1);
        let i = upper(&table.depths, depth);
        let j = upper(&table.distances, distance);
        let a = table.depths[i] - depth;
        let b = depth - table.depths[i - 1];
        let d = &table.distances;
        std::array::from_fn(|wave| {
            let row = &table.data[wave];
            let at = |column: usize| {
                let pos = i * d.len() + column;
                (a * row[pos - d.len()] + b * row[pos]) / (a + b)
            };
            let (t0, t1) = (at(j - 1), at(j));
            let slope = (t1 - t0) / (d[j] - d[j - 1]);
            (slope * distance + (t1 - slope * d[j])) * 1000.0
        })
    }
}
