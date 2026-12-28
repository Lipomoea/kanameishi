use crate::model::{Hypocenter, Input, Phase, Profile};
use crate::scenario::{Arrival, Scenario, Subset};
use crate::scoring::{inactive, wave_penalty, Choice, Selection};
use crate::travel::{Point, Tables};
use std::collections::VecDeque;

impl Hypocenter {
    fn normalize(self, profile: &Profile) -> Self {
        let point = Point {
            lat: self.point.lat.clamp(-90.0, 90.0),
            lng: (self.point.lng + 540.0) % 360.0 - 180.0,
        };
        Self {
            point,
            depth: self.depth.clamp(profile.min_depth, profile.max_depth),
        }
    }

    fn neighbors(self, degree: f64, depth: f64) -> [Self; 6] {
        let step = |lat, lng, z| Self {
            point: Point {
                lat: self.point.lat + lat,
                lng: self.point.lng + lng,
            },
            depth: self.depth + z,
        };
        [
            step(0.0, degree, 0.0),
            step(-degree, 0.0, 0.0),
            step(0.0, -degree, 0.0),
            step(degree, 0.0, 0.0),
            step(0.0, 0.0, -depth),
            step(0.0, 0.0, depth),
        ]
    }
}

struct Geometry {
    point: Point,
    distances: Vec<f64>,
    inactive: f64,
}

struct Travel {
    location: Hypocenter,
    arrivals: Vec<Arrival>,
    inactive: f64,
}

// Shared by every hypothesis in one synchronous fit, never across frames.
#[derive(Default)]
struct Cache {
    horizontal: VecDeque<Geometry>,
    travel: VecDeque<Travel>,
}

impl Cache {
    fn get(&mut self, input: &Input, tables: &Tables, location: Hypocenter) -> &Travel {
        if let Some(k) = self.travel.iter().position(|v| v.location == location) {
            return &self.travel[k];
        }
        let point = location.point;
        let geometry = if let Some(k) = self.horizontal.iter().position(|v| v.point == point) {
            &self.horizontal[k]
        } else {
            let mut distances = if self.horizontal.len() == 32 {
                self.horizontal.pop_front().unwrap().distances
            } else {
                Vec::new()
            };
            distances.clear();
            distances.extend(input.picks.iter().map(|p| point.distance(p.point)));
            let inactive = inactive(input, point, &distances);
            self.horizontal.push_back(Geometry {
                point,
                distances,
                inactive,
            });
            self.horizontal.back().unwrap()
        };
        let mut arrivals = if self.travel.len() == 64 {
            self.travel.pop_front().unwrap().arrivals
        } else {
            Vec::new()
        };
        arrivals.clear();
        arrivals.extend(geometry.distances.iter().map(|&distance| Arrival {
            distance,
            times: tables.times(location.depth, distance),
        }));
        self.travel.push_back(Travel {
            location,
            arrivals,
            inactive: geometry.inactive,
        });
        self.travel.back().unwrap()
    }
}

struct Fit {
    path: Scenario,
    location: Hypocenter,
    choices: Vec<Choice>,
    search_score: f64,
    wave_penalty: f64,
    origin: f64,
    rmse: f64,
    inactive: f64,
    unexplained: f64,
    first_level: usize,
    refit: bool,
    duplicate_failure: bool,
}

impl Fit {
    fn score(&self) -> f64 {
        self.search_score + self.wave_penalty
    }

    fn finish(&mut self, profile: &Profile) {
        if self.search_score.is_finite() {
            let config = self
                .path
                .stage
                .map_or(profile.default_penalty, |s| s.penalty);
            self.wave_penalty = wave_penalty(&self.choices, config, profile.slope);
        }
    }

    fn write(&self, output: &mut Vec<f64>) {
        output.extend([
            self.location.point.lat,
            self.location.point.lng,
            self.location.depth,
            self.path.last.map_or(2.0, |p| p as u8 as f64),
            self.first_level as f64,
            self.path.level() as f64,
            self.refit as u8 as f64,
            self.duplicate_failure as u8 as f64,
            self.origin,
            self.rmse,
            self.inactive,
            self.unexplained,
            self.search_score,
            self.wave_penalty,
            self.choices.len() as f64,
        ]);
        for c in &self.choices {
            output.extend([
                c.phase as u8 as f64,
                c.origin,
                c.time,
                c.distance,
                c.rank,
                c.weight,
                c.duplicate as u8 as f64,
            ]);
        }
    }
}

struct Search<'a> {
    input: &'a Input,
    tables: &'a Tables,
    cache: Cache,
    original: &'a Subset,
    total: f64,
}

impl Search<'_> {
    fn evaluate(&mut self, subset: &Subset, path: Scenario, location: Hypocenter) -> Fit {
        let mut result = Fit {
            path,
            location,
            choices: Vec::new(),
            search_score: f64::INFINITY,
            wave_penalty: 0.0,
            origin: 0.0,
            rmse: f64::INFINITY,
            inactive: 0.0,
            unexplained: 0.0,
            first_level: path.level(),
            refit: false,
            duplicate_failure: false,
        };
        let travel = self.cache.get(self.input, self.tables, location);
        if let Some((choices, entries)) = subset.classify(self.input, path, &travel.arrivals) {
            result.origin = entries.mean();
            result.rmse = entries.rmse(result.origin);
            result.inactive = travel.inactive;
            let selection = Selection::new(self.input, &choices, result.origin);
            result.unexplained = selection.unexplained(
                &self.original.weights,
                self.total,
                self.input.profile.unexplained,
            );
            result.search_score =
                result.rmse + result.inactive * self.input.inactive_weight + result.unexplained;
            result.choices = choices;
        }
        result
    }

    fn climb(&mut self, subset: &Subset, path: Scenario, seed: Hypocenter) -> Fit {
        let profile = &self.input.profile;
        let mut best = self.evaluate(subset, path, seed.normalize(profile));
        // A previously seen candidate cannot beat the current minimum. Keep
        // locations only, rather than 32 complete vectors of pick results.
        let mut seen = VecDeque::from([best.location]);
        let mut step = 0;
        for _ in 0..profile.iterations {
            let Some(&(degree, depth)) = profile.steps.get(step) else {
                break;
            };
            let start_score = best.search_score;
            for point in best.location.neighbors(degree, depth) {
                // JS normalizes both when creating a neighbor and when evaluating it.
                let point = point.normalize(profile).normalize(profile);
                if seen.contains(&point) {
                    continue;
                }
                if seen.len() == 32 {
                    seen.pop_front();
                }
                seen.push_back(point);
                let fit = self.evaluate(subset, path, point);
                if fit.search_score < best.search_score {
                    best = fit;
                }
            }
            if best.search_score >= start_score {
                step += 1;
            }
        }
        best
    }

    fn fit(&mut self, path: Scenario, seed: Hypocenter) -> Fit {
        let mut first = self.climb(self.original, path, seed);
        if !first.search_score.is_finite() {
            return first;
        }
        let selection = Selection::new(self.input, &first.choices, first.origin);
        let mut excluded: Vec<_> = first.choices.iter().map(|c| c.weight > 0.0).collect();
        for i in selection.selected {
            excluded[i] = false;
        }
        if !excluded.contains(&true) {
            return first;
        }
        // Keep the original phase, time and distance on excluded duplicates.
        for (i, &skip) in excluded.iter().enumerate() {
            if skip {
                first.choices[i].duplicate = true;
                first.choices[i].weight = 0.0;
            }
        }
        if selection.stations >= self.input.profile.min_stations {
            let reduced = Subset::new(self.input, &excluded);
            let mut second = self.climb(&reduced, path, first.location);
            if second.search_score.is_finite() {
                second.refit = true;
                for (i, &skip) in excluded.iter().enumerate() {
                    if skip {
                        second.choices[i] = first.choices[i];
                    }
                }
                return second;
            }
        }
        first.search_score = f64::INFINITY;
        first.duplicate_failure = true;
        first
    }
}

pub fn solve(input: &Input, tables: &Tables, output: &mut Vec<f64>) {
    let original = Subset::new(input, &vec![false; input.picks.len()]);
    let total = original.weights.iter().fold(0.0, |s, w| s + w);
    let mut search = Search {
        input,
        tables,
        original: &original,
        total,
        cache: Cache::default(),
    };
    for first in [Phase::P, Phase::S] {
        let mut best: Option<Fit> = None;
        for path in original.scenarios(input, first) {
            let mut result = search.fit(path, input.seeds[first as usize]);
            // S/P penalties rank final solutions only. Ties keep the earlier path.
            result.finish(&input.profile);
            if best.as_ref().is_none_or(|old| result.score() < old.score()) {
                best = Some(result);
            }
        }
        best.unwrap().write(output);
    }
}
