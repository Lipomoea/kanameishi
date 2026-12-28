use crate::travel::Point;
use std::slice::Iter;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hypocenter {
    pub point: Point,
    pub depth: f64,
}

#[derive(Clone, Copy)]
pub struct WavePenalty {
    pub threshold: f64,
    pub max: f64,
}

#[derive(Clone, Copy)]
pub struct Filter {
    pub count: usize,
    pub ratio: f64,
    pub minimum: f64,
}

#[derive(Clone, Copy)]
pub struct Stage {
    pub level: usize,
    pub filter: Filter,
    pub retain: f64,
    pub max_mean: f64,
    pub penalty: WavePenalty,
}

pub struct Profile {
    pub min_depth: f64,
    pub max_depth: f64,
    pub iterations: usize,
    pub min_stations: usize,
    pub reliable: usize,
    pub tie: f64,
    pub unexplained: f64,
    pub quantile: f64,
    pub slope: f64,
    pub greedy: Filter,
    pub default_penalty: WavePenalty,
    pub steps: Vec<(f64, f64)>,
    pub stages: Vec<Stage>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Phase {
    P,
    S,
    Low,
    Outlier,
}
impl Phase {
    pub fn used(self) -> bool {
        matches!(self, Self::P | Self::S)
    }
}

pub struct Pick {
    pub station: usize,
    pub point: Point,
    pub stamp: f64,
    pub weight: f64,
    pub strength: f64,
    pub order: usize,
    pub reference: bool,
    pub previous: [Option<Phase>; 2],
}

pub struct Input {
    pub profile: Profile,
    pub seeds: [Hypocenter; 2],
    pub picks: Vec<Pick>,
    pub station_count: usize,
    pub inactive_weight: f64,
    pub inactive: Vec<Point>,
}

// The input schema is written by HypocenterWasm.js in this order. No pointers
// supplied by JS are dereferenced. IDs and profile-specific rules stay in JS.
struct Reader<'a>(Iter<'a, f64>);
impl Reader<'_> {
    fn number(&mut self) -> f64 {
        *self.0.next().unwrap()
    }
    fn count(&mut self) -> usize {
        let n = self.number();
        assert!(n.is_finite() && n >= 0.0 && n.fract() == 0.0);
        n as usize
    }
    fn point(&mut self) -> Point {
        Point {
            lat: self.number(),
            lng: self.number(),
        }
    }
    fn penalty(&mut self) -> WavePenalty {
        WavePenalty {
            threshold: self.number(),
            max: self.number(),
        }
    }
    fn filter(&mut self) -> Filter {
        Filter {
            count: self.count(),
            ratio: self.number(),
            minimum: self.number(),
        }
    }
}

impl Input {
    pub fn read(input: &[f64]) -> Self {
        let mut r = Reader(input.iter());
        let profile = Profile {
            min_depth: r.number(),
            max_depth: r.number(),
            iterations: r.count(),
            min_stations: r.count(),
            reliable: r.count(),
            tie: r.number(),
            unexplained: r.number(),
            quantile: r.number(),
            slope: r.number(),
            greedy: r.filter(),
            default_penalty: r.penalty(),
            steps: (0..r.count()).map(|_| (r.number(), r.number())).collect(),
            stages: (0..r.count())
                .map(|_| Stage {
                    level: r.count(),
                    filter: r.filter(),
                    retain: r.number(),
                    max_mean: r.number(),
                    penalty: r.penalty(),
                })
                .collect(),
        };
        let seeds = std::array::from_fn(|_| Hypocenter {
            point: r.point(),
            depth: r.number(),
        });
        let station_count = r.count();
        let inactive_weight = r.number();
        let picks = (0..r.count())
            .map(|_| Pick {
                station: r.count(),
                point: r.point(),
                stamp: r.number(),
                weight: r.number(),
                strength: r.number(),
                order: r.count(),
                reference: r.number() != 0.0,
                previous: std::array::from_fn(|_| match r.count() {
                    1 => Some(Phase::P),
                    2 => Some(Phase::S),
                    _ => None,
                }),
            })
            .collect();
        let inactive = (0..r.count()).map(|_| r.point()).collect();
        assert_eq!(r.0.len(), 0);
        Self {
            profile,
            seeds,
            picks,
            station_count,
            inactive_weight,
            inactive,
        }
    }
}
