//! The rule that picks a mesh's level of detail for a source in a view, and the distance band in
//! which a source draws at all.
//!
//! A mesh with levels has simpler meshes for its lower levels, each with a switch measure: an
//! error, a distance, or the share of the screen's height that the bounds cover. Errors are the
//! largest distance between the level's surface and the base mesh's, in the units of the base
//! mesh's positions, as the asset tool measures them. Distances and coverage are set by hand. A
//! source draws the last level whose switch lies under the distance from the camera:
//!
//! ```text
//! error:    error × scale × factor / bias < distance
//! distance: distance_set × scale / bias < distance
//! coverage: radius × P[1][1] / (coverage × bias) < distance
//! ```
//!
//! `scale` is the largest axis scale of the source's world matrix. For a level given by its error,
//! and for the rule that hides a small bound, `distance` is the level distance: the distance from
//! the view's camera to the center of the source's bounding sphere, less half its radius
//! ([`LEVEL_RADIUS_SHARE`]), capped at a multiple of the distance to its nearest point
//! ([`LEVEL_NEAREST_SHARE`]), so a camera beside a large mesh measures the surface below it. For a
//! level given by a distance or by coverage, and for a distance band, it is the distance to the
//! sphere's nearest point. Both are at least [`LEAST_DISTANCE`]. An orthographic camera keeps 1 for
//! an error, whose pixels do not shrink with distance, and the nearest point for a distance, a
//! coverage or a band.
//! `factor` is the render height in pixels times the projection's `P[1][1]`, over twice the
//! threshold in pixels. `bias` raises or lowers the source's own threshold, as Godot's `lod_bias`
//! raises or lowers an object's: a bias above 1 makes every switch happen nearer, so the source
//! draws coarser levels, and a bias below 1 keeps its detail. The bias divides the factor of the
//! level rule and of the rule that hides a bound under the threshold, so both move together. The
//! base level's switch is 0, so it always passes. The rule keeps no state,
//! so every view and both frame builders pick the same level for the same source: the job workers
//! through [`LevelRule::pick`], and the GPU's culling shader by the same steps.
//!
//! A level with a measured error changes the picture by under a pixel at the threshold the asset
//! tool measures it at, so it switches at once. Once the governor raises the threshold above
//! [`MEASURED_FADE_FROM`], the switch shows, and the measured level then fades too. A preset's
//! own threshold never makes it fade, so a preset pays for no second draw. A level
//! given by distance or by a hand-set error changes the picture far more, and it always fades
//! where the switch would show: past each switch distance lies a fading band, [`FADE_BAND`] of the
//! switch distance long, in which the new level and the one before both draw. A fade amount `t`
//! runs from 0 to 1 across the band, and a dither gives each pixel to one level (see
//! [`fade_values`]). The frame builders make a fade bucket only for a level that fades.
//!
//! A source whose bounding sphere covers fewer pixels than the threshold draws nothing: the last
//! level holds no geometry. The sphere's world diameter times the factor measures the pixels it
//! covers, so the source hides while `diameter × factor < distance`, the same comparison that picks
//! every level. A view that counts levels in fewer rows than the camera's keeps the camera's factor
//! here ([`LevelRule::at_share`]). Past that hide distance a fading band gives the dither's share of the pixels to
//! nothing, which thins the coarsest level out rather than popping it away.
//!
//! A source also draws only inside its distance band, [`DrawRange`]: nothing nearer than the band's
//! start, and nothing past its end. Both edges fade over the same share of the nearest edge, so a
//! source that fades in or out does not pop. The shader draws the share that a fading band's dither
//! keeps, through the level's fade bucket.
//!
//! The frame builders keep a bucket per level, each with a [`LevelLink`]: the level's switch
//! measure, the bucket of the next coarser level, and the level's fade bucket.
//!
//! A mesh of leaf cards thins its own cards with distance ([`Card`]). Its cards are ranked so that
//! each leading share of them covers the crown evenly, and the vertex shaders draw a leading share
//! of them, the keep share `k`, enlarged so the crown keeps its cover:
//!
//! ```text
//! start: size × scale × cards / bias
//! k:     clamp((start / distance)², floor, 1)
//! ```
//!
//! `size` is the mesh's median card size, in the units of its positions, and `cards` is the
//! view's card factor ([`LevelRule::with_cards`]), so `start` is the distance at which a median
//! card covers the quality's card size in pixels or texels. `distance` is the camera's distance to
//! the nearest point of the bounds for the camera and its near cascade, so a shadow thins as the
//! leaves it falls from do, and the near side of a mesh that holds many plants never thins more
//! than its own pixels allow. A far cascade of the sun's shadows thins by its own texels and never
//! keeps more cards than the camera's share, and a far cascade or a mirror may keep fewer than the
//! mesh's fixed floor: the last keeps down to the share its own texels or pixels ask for, and its
//! floor is the greater of that and the share the crown's width asks for ([`LevelRule::below_floor`],
//! [`LevelRule::with_far_cards`]).
//! The mesh's levels are leading shares of its cards ([`Switch::Cards`]); each draws once the
//! shader has shrunk every card past its share to nothing, and a copy that draws a level never
//! keeps more of its cards than the level holds ([`LevelLink::card_share`]).

/// The bucket of a link that names none.
pub const NO_LINK: u32 = u32::MAX;

/// The highest level that a level code names, in its lowest bits.
pub const LEVEL_CODE_LEVEL_MAX: u32 = 15;
/// The bit of a level code that marks a source that the size rule or a draw range hid.
pub const LEVEL_CODE_HIDDEN: u32 = 1 << 4;
/// The place of the fade magnitude in a level code.
pub const LEVEL_CODE_FADE_SHIFT: u32 = 5;
/// The largest fade magnitude of a level code, in its own bits.
pub const LEVEL_CODE_FADE_MAX: u32 = 0x3f;
/// The bit of a level code that marks the side of a fading band that keeps the other level.
pub const LEVEL_CODE_NEGATIVE: u32 = 1 << 11;

/// The word that a debug view of levels reads beside an entry: the level of the draw, whether the
/// size rule or a draw range hid the source, and the share of a fading band that its level keeps,
/// with the sign that marks the side of the band. A source outside such a band has a fade of 0,
/// which keeps every pixel. The levels debug view's shader reads the same bits.
#[inline(always)]
pub fn level_code(level: u32, hidden: bool, fade: f32) -> u32 {
    let share = (fade.abs().clamp(0.0, 1.0) * LEVEL_CODE_FADE_MAX as f32).round() as u32;
    (level & LEVEL_CODE_LEVEL_MAX)
        | if hidden { LEVEL_CODE_HIDDEN } else { 0 }
        | (share << LEVEL_CODE_FADE_SHIFT)
        | if fade < 0.0 { LEVEL_CODE_NEGATIVE } else { 0 }
}

/// The share of the switch distance over which two levels hand over.
pub const FADE_BAND: f32 = 0.08;

/// The governed threshold, in pixels, above which a measured level hands over in a fading band.
///
/// A measured error covers this many pixels at its switch, so the switch shows once the governed
/// threshold rises past about one and a half pixels. Below this the picture changes by under a
/// pixel and the band costs a second draw for nothing. The threshold here is the one in force after
/// the governor's detail steps, which the frame receives. Only a threshold that the governor
/// raised counts: Low's own two pixels keep its measured levels switching at once, as its phones
/// pay for each second draw.
pub const MEASURED_FADE_FROM: f32 = 1.5;

/// The smallest fade value of the new level in a band, so that its sign marks it even at the
/// band's start, where it covers no pixel yet.
const LEAST_FADE: f32 = 1.0e-6;

/// The smallest distance that the rule compares, in meters. A camera inside a source's bounds
/// measures this distance, so the source keeps its base level.
pub const LEAST_DISTANCE: f32 = 1.0e-3;

/// The least keep share of any mesh in the camera's picture: a crown never draws fewer than a
/// sixteenth of its cards there, each grown four times.
pub const CARD_FLOOR: f32 = 1.0 / 16.0;

/// The factor by which a kept card grows for its share's cover: the inverse root of the mean
/// cover of the shrink band per share (`vertex.wgsl`).
pub const CARD_GROW: f32 = 0.9288;

/// How much wider, in a view's own texels or pixels, a far map's or mirror's grown card may get
/// than the camera's grown card while the card's outer edge moves by one of those units: the
/// square root of two over the share of its reach that lies past its growth anchor.
pub const CARD_OUTLINE_STEP: f32 = 2.357;

/// The share of a bounding sphere's radius that the camera's level distance takes off the distance
/// to the sphere's center. A level's error is its largest anywhere on the mesh, so measuring to the
/// nearest point of the bounds keeps a large mesh's fine levels far out, where its near side shows
/// them and the rest of the mesh does not. Half the radius keeps the near side within the threshold
/// in the desert's held frames, at about 14% fewer triangles than the nearest point; the center
/// itself lets the near side of a large copy show its level (D-137). [`LEVEL_NEAREST_SHARE`] caps
/// the result near a large mesh, where half its radius can be far larger than the surface below the
/// camera.
pub const LEVEL_RADIUS_SHARE: f32 = 0.5;

/// The multiple of the distance to a bounding sphere's nearest point that caps the level distance
/// for an error. The half-radius measure alone treats a camera in the outer half of a large sphere
/// as far from the surface below it: a ground two kilometres across holds the camera 293 m from
/// the surface it stands on. The cap brings a camera near the surface back to the nearest point,
/// at the cost of comparing the error over two pixels there rather than one (D-347).
pub const LEVEL_NEAREST_SHARE: f32 = 2.0;

/// What a level's switch distance is measured by.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Switch {
    /// The level's error, in the units of the base mesh's positions, from the asset tool's
    /// measurement or set by hand. The default.
    #[default]
    Error = 0,
    /// A distance in meters from the camera to the nearest point of the bounds, for a source of
    /// scale 1.
    Distance = 1,
    /// The share of the render's height that the bounds cover, from 0 to 1: the level draws while
    /// the bounds cover less than this, whatever the distance.
    Coverage = 2,
    /// A leading share of a leaf-card mesh's cards: a size in the units of the base mesh's
    /// positions, which switches as an error does at the camera's card factor, at the camera's
    /// distance in every view ([`Card`]).
    Cards = 3,
    /// An error in a camera's view and in a lamp's, as [`Switch::Error`] measures it. The sun's
    /// shadow views draw the level at every distance, once each finer level given before it has
    /// switched: its shape there is the finer levels' own, as a card's that lies square to the sun,
    /// so finer levels would only draw more triangles into the same shadow. A lamp's view keeps the
    /// finer levels: its rays spread, and the level promises its shape for the sun's parallel rays
    /// alone.
    ErrorFlatToSun = 4,
}

impl Switch {
    /// The measure that a level's stored bits name.
    #[inline(always)]
    pub fn from_bits(bits: u32) -> Switch {
        match bits {
            1 => Switch::Distance,
            2 => Switch::Coverage,
            3 => Switch::Cards,
            4 => Switch::ErrorFlatToSun,
            _ => Switch::Error,
        }
    }
}

/// The distances at which a source draws: from the start distance, which is 0 for none, to the
/// end distance, which is infinite for none. Both edges fade over a band.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawRange {
    /// The nearest distance at which the source draws, 0 for none.
    pub start: f32,
    /// The farthest distance at which the source draws, infinite for none.
    pub end: f32,
}

impl DrawRange {
    /// The range of a source that draws at every distance.
    pub const NONE: DrawRange = DrawRange {
        start: 0.0,
        end: f32::INFINITY,
    };

    /// The range from `start` to `end`.
    #[inline(always)]
    pub fn new(start: f32, end: f32) -> Self {
        Self { start, end }
    }

    /// True when the source draws at every distance.
    #[inline(always)]
    pub fn is_none(&self) -> bool {
        self.start <= 0.0 && !self.end.is_finite()
    }
}

impl Default for DrawRange {
    fn default() -> Self {
        Self::NONE
    }
}

/// How a mesh of leaf cards thins its cards: the median size of a card, the least share of the
/// cards that draws in the camera's picture, and the least share that the crown's own width asks
/// for. A mesh without cards has a size of 0.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Card {
    /// The median size of a card, in the units of the mesh's positions, 0 for no cards.
    pub size: f32,
    /// The least share of the cards that draws at any distance in the camera's picture.
    pub floor: f32,
    /// The least share of the cards that keeps a grown card within the crown's width, at most 1.
    pub width_floor: f32,
}

impl Card {
    /// No cards: the mesh draws whole.
    pub const NONE: Card = Card {
        size: 0.0,
        floor: 1.0,
        width_floor: 1.0,
    };

    /// Cards that never thin, for a mesh whose vertices hold card records but no measured cards,
    /// such as one whose plan has not arrived: each copy lists a card word whose share is 1, so a
    /// build that reads the word draws every card whole.
    pub const WHOLE: Card = Card {
        size: 1.0,
        floor: 1.0,
        width_floor: 1.0,
    };

    /// True for a mesh that thins its cards.
    #[inline(always)]
    pub fn on(&self) -> bool {
        self.size > 0.0
    }
}

/// The bit of a level's switch word that says that the level takes over at once.
pub const AT_ONCE: u32 = 8;

/// A bucket's level of detail: the level's switch measure, the bucket of the next coarser level,
/// and the level's fade bucket, each [`NO_LINK`] for none, and how the mesh thins its cards.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LevelLink {
    /// The level's switch value, 0 for a base level.
    pub value: f32,
    /// What the switch distance is measured by.
    pub switch: Switch,
    /// The bucket of the next coarser level.
    pub next: u32,
    /// The level's fade bucket.
    pub fade: u32,
    /// True when the level takes over from the one before it at once, and not across a band, as a
    /// base level does, which has none before it. It may have a fade bucket all the same, for the
    /// edges of a distance range or for the band of the level after it.
    pub at_once: bool,
    /// How the mesh thins its cards, [`Card::NONE`] for a mesh without.
    pub card: Card,
}

impl LevelLink {
    /// The link of a bucket without levels.
    pub const NONE: LevelLink = LevelLink {
        value: 0.0,
        switch: Switch::Error,
        next: NO_LINK,
        fade: NO_LINK,
        at_once: false,
        card: Card::NONE,
    };

    /// The word that tells the culling shader the measure of the switch value, with the bit
    /// [`AT_ONCE`] for a level that takes over at once.
    pub fn switch_word(&self) -> u32 {
        self.switch as u32 | if self.at_once { AT_ONCE } else { 0 }
    }

    /// True when the bucket has a coarser level after it.
    #[inline(always)]
    pub fn has_next(&self) -> bool {
        self.next != NO_LINK
    }

    /// True when a source of the bucket must be read on its own: it picks a level, or it thins
    /// its cards by its distance.
    #[inline(always)]
    pub fn picks(&self) -> bool {
        self.has_next() || self.card.on()
    }

    /// The largest share of its mesh's cards that the bucket's level holds whole: the keep share
    /// at the level's switch for a level of cards, 1 for any other level. A copy that draws the
    /// level keeps no more than this, so a level that draws before its switch, as a staged file's
    /// coarser level does while a finer one downloads, grows its cards to the crown's cover.
    #[inline(always)]
    pub fn card_share(&self) -> f32 {
        if self.switch == Switch::Cards && self.value > 0.0 {
            let share = self.card.size / self.value;
            (share * share).min(1.0)
        } else {
            1.0
        }
    }
}

impl Default for LevelLink {
    fn default() -> Self {
        Self::NONE
    }
}

/// Where a view measures the errors of levels and patches, and the size of a bound that hides.
///
/// A camera's view measures them on its own screen, at the camera's distance. A light's shadow view
/// measures them in the texels of its own map, so the level that a caster draws in it does not
/// follow the camera: a cached shadow map stays valid while the camera moves. Distance bands, and
/// levels given by a distance or by screen coverage, keep the camera's distance in every view, as
/// their authors set them for the camera.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Measure {
    /// The camera's own distance.
    #[default]
    Camera,
    /// An orthographic light view: the same size of texel at every distance, so the distance is 1.
    Parallel,
    /// A perspective light view from a point relative to the camera: the distance from that point
    /// to the nearest point of the bounds.
    From([f32; 3]),
}

/// The lens of a light's shadow view, by which its rule measures errors in its own texels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LightLens {
    /// An orthographic view whose texels are `texel` meters wide.
    Parallel {
        /// The width of one texel, in meters.
        texel: f32,
    },
    /// A perspective view from `eye`, relative to the camera, whose texels are `texel` meters wide
    /// at one meter from it.
    Point {
        /// The light's place relative to the camera.
        eye: [f32; 3],
        /// The width of one texel at a meter from the light, in meters.
        texel: f32,
    },
}

/// The distances that a view's rule compares for one bounding sphere: the camera's, which
/// distance bands and levels given by a distance or by coverage read, the one that errors and the
/// hiding of small bounds read ([`Measure`]), and the distance by which leaf cards thin, which card
/// levels read in every view.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Distances {
    /// The distance from the camera to the nearest point of the bounds, or 1 for an orthographic
    /// camera.
    pub camera: f32,
    /// The distance at which errors are compared.
    pub error: f32,
    /// The distance by which leaf cards thin: the nearest point of the bounds for a camera or a
    /// mirror, or 1 for an orthographic camera or a far shadow map's own texels.
    pub level: f32,
}

impl Distances {
    /// Every distance times `k`.
    #[inline(always)]
    pub fn scaled(self, k: f32) -> Self {
        Self {
            camera: self.camera * k,
            error: self.error * k,
            level: self.level * k,
        }
    }

    /// The distance that a level's switch measured by `switch` compares with.
    #[inline(always)]
    pub fn of(&self, switch: Switch) -> f32 {
        match switch {
            Switch::Error | Switch::ErrorFlatToSun => self.error,
            Switch::Distance | Switch::Coverage => self.camera,
            Switch::Cards => self.level,
        }
    }
}

impl From<f32> for Distances {
    /// One distance for every measure, as a camera's view compares them.
    #[inline(always)]
    fn from(distance: f32) -> Self {
        Self {
            camera: distance,
            error: distance,
            level: distance,
        }
    }
}

/// What a view's choice of levels reads: the factor of the rule, the projection's `P[1][1]`, true
/// for an orthographic camera, the share of the switch distance that a fading band covers, 0
/// where levels switch at once, and where the view measures errors. A factor of 0 turns the
/// choice off: every source draws its base level.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LevelRule {
    /// The render height times `P[1][1]`, over twice the threshold in pixels. In a light's view, one
    /// over the texel's width times the threshold in texels.
    pub factor: f32,
    /// The factor of the rule that hides a small bound: the same as `factor`, but the camera's in a
    /// view that sees as the camera does with fewer rows.
    pub bounds: f32,
    /// The camera's projection's `P[1][1]`, which a level given by screen coverage reads.
    pub p11: f32,
    /// True for an orthographic camera.
    pub orthographic: bool,
    /// The share of a switch distance that a fading band covers.
    pub band: f32,
    /// Where the view measures errors.
    pub measure: Measure,
    /// The view's card factor: its own render height and projection, a mirror's own pixels, or a
    /// far map's world texels, over twice the size at which a mesh's leaf cards start to thin, or
    /// 0 where cards never thin ([`Card`]).
    pub cards: f32,
    /// The camera's card factor while `cards` is a far shadow map's own texel factor, so the map
    /// never keeps more cards than the camera's share; 0 while `cards` is the camera's own, or
    /// when no cap applies.
    pub camera_cards: f32,
    /// True when `cards` counts world texels directly, so leaf cards thin by the map's texels and
    /// not by a distance from the camera.
    pub card_texels: bool,
    /// True when the view may keep fewer cards than the mesh's fixed floor: a far shadow map or a
    /// mirror, whose own texels or pixels bound its lower share and the crown's width keeps it
    /// from fraying a narrow crown.
    pub lower_cards: bool,
    /// The size in pixels or texels at which a median card starts to thin, which a far map's or a
    /// mirror's lower share is measured against; 0 where cards never thin.
    pub card_pixels: f32,
}

/// The buckets that a source draws in a view: one level's bucket, or inside a fading band the fade
/// buckets of the new level and of the level before it, with the fade amount from 0 to 1. A source
/// inside a distance band's edge draws a share of its pixels through its level's fade bucket.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Picked {
    /// One level's bucket.
    One(u32),
    /// Inside a fading band: the fade buckets of the new level and of the old, and the fade
    /// amount.
    Fade {
        /// The new level's fade bucket.
        new: u32,
        /// The old level's fade bucket.
        old: u32,
        /// The fade amount, from 0 to 1.
        t: f32,
    },
    /// Inside the band at the start of the source's distance range: the fade bucket of the level
    /// that draws, and the share of the pixels that it keeps, from 0 to 1.
    FadeIn {
        /// The level's fade bucket.
        bucket: u32,
        /// The share of the pixels that the dither keeps.
        t: f32,
    },
    /// The source covers fewer pixels than the threshold, or lies outside its distance range: it
    /// draws nothing.
    Hidden,
    /// The source lies in the band past its hide distance or its range's end: the level it would
    /// draw keeps the dither's share of the pixels, which thins it out.
    FadeOut {
        /// The level's fade bucket.
        old: u32,
        /// The share of the pixels that the dither drops, from 0 to 1.
        t: f32,
    },
}

/// One bucket that a pick writes: the bucket, the fade value that its word holds (positive for the
/// new level of a band, negative for the old), and whether the source draws only its hidden marker.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PickedEntry {
    /// The bucket that the entry draws in.
    pub bucket: u32,
    /// The fade value of a fading level, or 0 for a level that draws whole.
    pub fade: f32,
    /// True for a source that a levels view draws at its base bucket, marked hidden.
    pub hidden: bool,
    /// True for an entry that takes two words of a view's list: the entry, then its fade value,
    /// its level code or its card word.
    pub pair: bool,
}

impl Picked {
    /// The buckets that this pick writes: one, two for a fading band, or the base bucket of a
    /// hidden source in a levels view, and how many are used. Each entry says whether it takes two
    /// words of a view's list in place of one: in a band's fade buckets, in a levels view, and in
    /// a bucket that `thins` its cards. The count pass, the place pass and the copy count all write
    /// their lists through this, so one rule names the buckets and the words they take.
    pub fn entries(
        &self,
        home: u32,
        codes: bool,
        thins: impl Fn(u32) -> bool,
    ) -> ([PickedEntry; 2], usize) {
        let fading = !matches!(self, Self::One(_));
        let entry = |bucket, fade, hidden| PickedEntry {
            bucket,
            fade,
            hidden,
            pair: codes || fading || thins(bucket),
        };
        match *self {
            Self::One(bucket) => ([entry(bucket, 0.0, false), PickedEntry::default()], 1),
            Self::Fade { new, old, t } => {
                let (fade_new, fade_old) = fade_values(t);
                (
                    [entry(new, fade_new, false), entry(old, fade_old, false)],
                    2,
                )
            }
            Self::FadeIn { bucket, t } => (
                [
                    entry(bucket, t.max(LEAST_FADE), false),
                    PickedEntry::default(),
                ],
                1,
            ),
            Self::FadeOut { old, t } => ([entry(old, -t, false), PickedEntry::default()], 1),
            Self::Hidden if codes => ([entry(home, 0.0, true), PickedEntry::default()], 1),
            Self::Hidden => ([PickedEntry::default(); 2], 0),
        }
    }
}

impl LevelRule {
    /// The rule of a view drawn `render_height` pixels high with the projection's `P[1][1]` of
    /// `p11`, with a threshold of `threshold` pixels and a fading band of `band`.
    pub fn new(
        render_height: f32,
        p11: f32,
        orthographic: bool,
        threshold: f32,
        band: f32,
    ) -> Self {
        let factor = if threshold > 0.0 && render_height > 0.0 {
            render_height * p11.abs() / (2.0 * threshold)
        } else {
            0.0
        };
        Self {
            factor,
            bounds: factor,
            p11: p11.abs(),
            orthographic,
            band,
            measure: Measure::Camera,
            cards: 0.0,
            camera_cards: 0.0,
            card_texels: false,
            lower_cards: false,
            card_pixels: 0.0,
        }
    }

    /// The rule of a camera drawn `render_height` pixels high, whose leaf cards start to thin
    /// where a median card covers `pixels` pixels. 0 keeps every card. The governor's raised
    /// threshold leaves it as it is, so no step of the governor moves every plant's cards at once.
    pub fn with_cards(self, render_height: f32, pixels: f32) -> Self {
        let cards = if pixels > 0.0 && render_height > 0.0 {
            render_height * self.p11.abs() / (2.0 * pixels)
        } else {
            0.0
        };
        Self {
            cards,
            card_pixels: pixels,
            ..self
        }
    }

    /// The rule of a view that sees as this rule's camera does, at `share` of its render height.
    /// Errors and leaf cards count that view's own pixels. Small bounds keep the camera's: a lamp
    /// that shows in the camera's picture stays in the other one, at its coarsest level. A share of
    /// 1 changes nothing.
    pub fn at_share(self, share: f32) -> Self {
        Self {
            factor: self.factor * share,
            cards: self.cards * share,
            ..self
        }
    }

    /// The card factor of a light's own view, whose leaf cards start to thin where a median card
    /// covers `pixels` texels of the view's map: a spot or point light's shadow thins by its own
    /// map's texels, so it neither draws every card whole nor follows the camera's share, which
    /// would go stale in a tile that a camera move does not redraw. The factor is the light's own,
    /// from the size of one of its texels, so it stays as the camera moves.
    pub fn with_light_cards(self, lens: LightLens, pixels: f32) -> Self {
        let texel = match lens {
            LightLens::Parallel { texel } => texel,
            LightLens::Point { texel, .. } => texel,
        };
        let cards = if self.on() && pixels > 0.0 && texel > 0.0 {
            1.0 / (texel * pixels)
        } else {
            0.0
        };
        Self {
            cards,
            card_pixels: pixels,
            ..self
        }
    }

    /// A view that may keep fewer cards than a mesh's fixed floor: a far shadow map or a mirror.
    /// Its own card factor and the crown's width then set the lowest share.
    pub fn below_floor(self) -> Self {
        Self {
            lower_cards: true,
            ..self
        }
    }

    /// A far shadow cascade's card rule: cards thin by the cascade's own texels, never keeping
    /// more cards than the camera's share, and may keep fewer than the mesh's fixed floor down to
    /// the share its texels ask for and the crown's width allows. A near cascade, or a spot or
    /// point light's tile, keeps the rule that it had.
    pub fn with_far_cards(self, lens: LightLens, pixels: f32) -> Self {
        let texel = match lens {
            LightLens::Parallel { texel } => texel,
            LightLens::Point { texel, .. } => texel,
        };
        let camera_cards = self.cards;
        let own = self.on() && pixels > 0.0 && texel > 0.0;
        Self {
            cards: if own { 1.0 / (texel * pixels) } else { 0.0 },
            camera_cards: if own { camera_cards } else { 0.0 },
            card_texels: own,
            lower_cards: own,
            card_pixels: pixels,
            ..self
        }
    }

    /// The rule of a light's shadow view through `lens`, beside the camera's rule `camera`: a level
    /// draws while its error covers fewer than `threshold` texels of the view's map, and a bound
    /// whose diameter covers fewer hides. Distance bands, and levels given by a distance or by
    /// coverage, keep the camera's measures. Shadow views draw no fading band. Off when the
    /// camera's rule is off or the threshold is 0.
    pub fn for_light(camera: &LevelRule, lens: LightLens, threshold: f32) -> Self {
        let (texel, measure) = match lens {
            LightLens::Parallel { texel } => (texel, Measure::Parallel),
            LightLens::Point { eye, texel } => (texel, Measure::From(eye)),
        };
        let factor = if camera.on() && threshold > 0.0 && texel > 0.0 {
            1.0 / (texel * threshold)
        } else {
            0.0
        };
        Self {
            factor,
            bounds: factor,
            p11: camera.p11,
            orthographic: camera.orthographic,
            band: 0.0,
            measure,
            cards: camera.cards,
            camera_cards: 0.0,
            card_texels: false,
            lower_cards: false,
            card_pixels: camera.card_pixels,
        }
    }

    /// True when the rule picks levels at all.
    #[inline(always)]
    pub fn on(&self) -> bool {
        self.factor > 0.0
    }

    /// The rule as the culling shader's uniform reads it.
    pub fn uniform(&self) -> [f32; 4] {
        let orthographic = if self.orthographic { 1.0 } else { 0.0 };
        [self.factor, orthographic, self.band, self.p11]
    }

    /// Where the view measures errors, as the shaders read it: the point that a perspective light
    /// view measures from, then 0 for the camera's distance, 1 for an orthographic light view and
    /// 2 for a perspective one.
    pub fn measure_uniform(&self) -> [f32; 4] {
        match self.measure {
            Measure::Camera => [0.0; 4],
            Measure::Parallel => [0.0, 0.0, 0.0, 1.0],
            Measure::From([x, y, z]) => [x, y, z, 2.0],
        }
    }

    /// The distance that the rule compares for a bounding sphere whose center lies at `center`
    /// relative to the camera and whose radius is `radius`: the distance to its nearest point, at
    /// least [`LEAST_DISTANCE`]. This is the distance of a level given by a distance, of a level
    /// given by coverage, and of a draw range, which their authors set in meters, and it holds for
    /// an orthographic camera too. A level given by an error compares [`LevelRule::error_distance`]
    /// instead, which stays 1 for an orthographic camera because its pixels do not shrink with
    /// distance.
    #[inline(always)]
    pub fn distance(&self, center: [f32; 3], radius: f32) -> f32 {
        nearest(center, radius)
    }

    /// The distance at which the view compares errors for a bounding sphere whose center lies at
    /// `center` relative to the camera and whose radius is `radius` ([`Measure`]): the camera's
    /// level distance, at [`LEVEL_RADIUS_SHARE`] of the radius inside the bounds but no more than
    /// [`LEVEL_NEAREST_SHARE`] times the nearest point, or a perspective light's distance to the
    /// nearest point. A light keeps the nearest point because a caster's level must stay within a
    /// texel of its surface everywhere, which the normal bias hides.
    #[inline(always)]
    pub fn error_distance(&self, center: [f32; 3], radius: f32) -> f32 {
        match self.measure {
            Measure::Camera if self.orthographic => 1.0,
            Measure::Camera => level_distance(center, radius),
            Measure::Parallel => 1.0,
            Measure::From(eye) => nearest(
                [center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]],
                radius,
            ),
        }
    }

    /// The distance at which a tree of cluster patches compares errors: the nearest point of the
    /// patch's bounds in every view. A patch's sphere encloses its children's, so a nearer measure
    /// never puts a child farther than its parent, and a cut leaves no hole and draws nothing
    /// twice.
    #[inline(always)]
    pub fn patch_distance(&self, center: [f32; 3], radius: f32) -> f32 {
        match self.measure {
            // An orthographic camera compares a patch's error by the shader's measure of 1, since
            // its pixels do not shrink with distance.
            Measure::Camera if self.orthographic => 1.0,
            Measure::Camera => self.distance(center, radius),
            _ => self.error_distance(center, radius),
        }
    }

    /// Both distances that the rule compares for a bounding sphere at `center` relative to the
    /// camera, of radius `radius`.
    #[inline(always)]
    pub fn distances(&self, center: [f32; 3], radius: f32) -> Distances {
        let camera = self.distance(center, radius);
        Distances {
            camera,
            error: self.error_distance(center, radius),
            level: if self.card_texels || self.orthographic {
                1.0
            } else {
                camera
            },
        }
    }

    /// The share of a leaf-card mesh's cards that a source draws, with `card` its mesh's cards, at
    /// the distances for leaf cards `distance` ([`Distances`]), with a world matrix of largest
    /// axis scale `scale` and a threshold bias of `bias`: the square of the distance at which a
    /// median card covers the rule's card size in pixels or texels over the view's distance.
    /// A far map or a mirror may keep fewer cards than the mesh's fixed floor: its grown cards
    /// then stay within about one of its own texels or pixels wider than the camera's grown card,
    /// so the shadow's outline and its self-shadowing stay near the camera's, and never below the
    /// crown's width floor. 1 for a mesh without cards and for a rule whose cards never thin.
    #[inline(always)]
    pub fn keep_share(
        &self,
        card: &Card,
        scale: f32,
        distance: impl Into<Distances>,
        bias: f32,
    ) -> f32 {
        if !card.on() || self.cards <= 0.0 {
            return 1.0;
        }
        let bias = if bias > 0.0 { bias } else { 1.0 };
        let at = distance.into();
        if self.lower_cards {
            return self.card_keep_target(card, scale, at, bias);
        }
        let view = card.size * scale * self.cards / bias / at.level.max(LEAST_DISTANCE);
        (view * view).clamp(card.floor, 1.0)
    }

    /// The factor by which a source's culling sphere grows in a view that may keep fewer cards
    /// than the mesh's fixed floor, as the culling shader grows its frustum bound (`Survivor.bound`
    /// in `cull.wgsl`): 1 for a view that keeps the camera's floor, or a bucket without leaf cards.
    /// The share the growth reads is the bucket's own keep, no more than the share of its cards
    /// that its level holds ([`LevelLink::card_share`]).
    #[inline(always)]
    pub fn card_bound_grow(
        &self,
        link: &LevelLink,
        scale: f32,
        distance: impl Into<Distances>,
        bias: f32,
    ) -> f32 {
        if !self.lower_cards || !link.card.on() || self.cards <= 0.0 {
            return 1.0;
        }
        let keep = self
            .keep_share(&link.card, scale, distance, bias)
            .min(link.card_share());
        (CARD_GROW * (link.card.floor / keep.max(1.0e-4)).sqrt()).max(1.0)
    }

    /// The keep share of a far map or a mirror, with `card` the mesh's cards at `scale` and
    /// `at` the view's distances. The view's own share, and the camera's for a far cascade, pick
    /// the current cards; the view may grow them until their outer edge moves by one of its own
    /// texels or pixels, as the share of their growth, no lower than the crown's width floor.
    #[inline(never)]
    fn card_keep_target(&self, card: &Card, scale: f32, at: Distances, bias: f32) -> f32 {
        if !card.on() || self.cards <= 0.0 {
            return 1.0;
        }
        let view_distance = if self.card_texels {
            1.0
        } else {
            at.level.max(LEAST_DISTANCE)
        };
        let view = card.size * scale * self.cards / bias / view_distance;
        let view_keep = view * view;
        let old_raw = if self.camera_cards > 0.0 {
            let camera_distance = if self.orthographic {
                1.0
            } else {
                at.camera.max(LEAST_DISTANCE)
            };
            let camera = card.size * scale * self.camera_cards / bias / camera_distance;
            camera * camera
        } else {
            view_keep
        };
        let old_keep = old_raw.clamp(card.floor, 1.0);
        if self.card_pixels <= 0.0 || !view_keep.is_finite() || view_keep <= 0.0 {
            return old_keep;
        }
        let units = self.card_pixels * view_keep.sqrt();
        let grown_old = CARD_GROW / old_keep.sqrt();
        let grown_new = grown_old + CARD_OUTLINE_STEP / units;
        let target = (CARD_GROW / grown_new) * (CARD_GROW / grown_new);
        let floor = card.width_floor.min(old_keep);
        target.clamp(floor, old_keep)
    }

    /// The distance at which a level with `link` switches in, for a source of largest axis scale
    /// `scale` and world radius `radius`, at a threshold bias of `bias`.
    #[inline(always)]
    pub fn switch_distance(&self, link: &LevelLink, scale: f32, radius: f32, bias: f32) -> f32 {
        let bias = if bias > 0.0 { bias } else { 1.0 };
        match link.switch {
            Switch::ErrorFlatToSun if self.measure == Measure::Parallel => 0.0,
            Switch::Error | Switch::ErrorFlatToSun => link.value * scale * (self.factor / bias),
            Switch::Cards if self.cards > 0.0 => link.value * scale * (self.cards / bias),
            Switch::Cards => f32::INFINITY,
            Switch::Distance => link.value * scale / bias,
            Switch::Coverage => {
                if link.value > 0.0 && self.p11 > 0.0 {
                    radius * self.p11 / (link.value * bias)
                } else {
                    f32::INFINITY
                }
            }
        }
    }

    /// The buckets that a source of base bucket `home` draws, at `distance` ([`Distances`], or one
    /// distance for both) with a world matrix of largest axis scale `scale` and a bounding sphere of
    /// world radius `radius`, given each bucket's link in `links`, inside the distance range
    /// `range`. `bias` raises the source's threshold above 1, for coarser levels, or lowers it
    /// below 1, for finer ones.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn pick(
        &self,
        links: &[LevelLink],
        home: u32,
        scale: f32,
        radius: f32,
        distance: impl Into<Distances>,
        bias: f32,
        range: DrawRange,
    ) -> Picked {
        let distance = distance.into();
        let mut before = home;
        let mut level = home;
        let mut next = self.first_link(links, home);
        while next != NO_LINK && {
            let link = &links[next as usize];
            if link.switch == Switch::Cards {
                // A card level picks by its keep share, clamped to the mesh's floor for the camera's
                // view and lowered by its own texels or pixels for a far map or mirror.
                self.keep_share(&links[home as usize].card, scale, distance, bias)
                    < link.card_share()
            } else {
                self.switch_distance(link, scale, radius, bias) < distance.of(link.switch)
            }
        } {
            before = level;
            level = next;
            next = links[level as usize].next;
        }
        self.settle(
            links, home, level, before, scale, radius, distance, bias, range,
        )
    }

    /// The buckets that [`LevelRule::pick`] gives at `near` and at `far`, from one walk of the
    /// source's levels: the same two answers as two calls, for `near` no greater than `far`. A
    /// level's switch distance stops the walk at `near` whenever it stops it at `far`, so the walk
    /// to `far` passes the place where the walk to `near` stops.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn pick_both(
        &self,
        links: &[LevelLink],
        home: u32,
        scale: f32,
        radius: f32,
        near: impl Into<Distances>,
        far: impl Into<Distances>,
        bias: f32,
        range: DrawRange,
    ) -> [Picked; 2] {
        let (near, far) = (near.into(), far.into());
        debug_assert!(
            !(near.camera > far.camera || near.error > far.error || near.level > far.level),
            "the near distance lies past the far one"
        );
        let ((near_level, near_before), (far_level, far_before)) =
            self.walk_both(links, home, scale, radius, near, far, bias);
        [
            self.settle(
                links,
                home,
                near_level,
                near_before,
                scale,
                radius,
                near,
                bias,
                range,
            ),
            self.settle(
                links, home, far_level, far_before, scale, radius, far, bias, range,
            ),
        ]
    }

    /// The levels where the walk for [`Self::pick_both`] stops at each edge, each with the level
    /// before it: the level whose switch last passed, before [`Self::settle`] places the source in
    /// its distance range, its fade bands and its hide distance.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn walk_both(
        &self,
        links: &[LevelLink],
        home: u32,
        scale: f32,
        radius: f32,
        near: Distances,
        far: Distances,
        bias: f32,
    ) -> ((u32, u32), (u32, u32)) {
        let mut before = home;
        let mut level = home;
        let mut stop_near = None;
        let mut next = self.first_link(links, home);
        while next != NO_LINK {
            let link = &links[next as usize];
            // The same comparisons as the single walk's, so a switch distance that is not a number
            // stops both walks there.
            let passes = |distance: Distances| {
                if link.switch == Switch::Cards {
                    self.keep_share(&links[home as usize].card, scale, distance, bias)
                        < link.card_share()
                } else {
                    self.switch_distance(link, scale, radius, bias) < distance.of(link.switch)
                }
            };
            let (passes_near, passes_far) = (passes(near), passes(far));
            if stop_near.is_none() && !passes_near {
                stop_near = Some((level, before));
            }
            if !passes_far {
                break;
            }
            before = level;
            level = next;
            next = links[level as usize].next;
        }
        (stop_near.unwrap_or((level, before)), (level, before))
    }

    /// The buckets that a source of base bucket `home` may draw at any distance from `near` to
    /// `far`, with a world matrix of largest axis scale `scale` and a bounding sphere of world
    /// radius `radius`: the buckets that [`Self::pick_both`] gives at both ends, and the bucket and
    /// fade buckets of every level that the walk passes between the two ends' levels. A window
    /// that holds two decision points can leave the shader on a level that neither end names, so a
    /// count that reads the ends alone can fall short of the copy that the shader appends.
    #[allow(clippy::too_many_arguments)]
    pub fn pick_span(
        &self,
        links: &[LevelLink],
        home: u32,
        scale: f32,
        radius: f32,
        near: Distances,
        far: Distances,
        bias: f32,
        range: DrawRange,
        codes: bool,
        mut each: impl FnMut(u32),
    ) {
        let ((first, first_before), (last, last_before)) =
            self.walk_both(links, home, scale, radius, near, far, bias);
        // The buckets that each end names: the level's own bucket and, inside a band, its fade
        // bucket and the one before it.
        let mut starts = [u32::MAX; 2];
        let mut starts_len = 0;
        let mut ends = [u32::MAX; 2];
        let mut ends_len = 0;
        for (index, (level, before)) in [(first, first_before), (last, last_before)]
            .into_iter()
            .enumerate()
        {
            let distance = if index == 0 { near } else { far };
            let picked = self.settle(
                links, home, level, before, scale, radius, distance, bias, range,
            );
            let (entries, len) = picked.entries(home, codes, |_| false);
            for entry in &entries[..len] {
                let (buckets, count) = if index == 0 {
                    (&mut starts, &mut starts_len)
                } else {
                    (&mut ends, &mut ends_len)
                };
                buckets[*count] = entry.bucket;
                *count += 1;
                each(entry.bucket);
            }
        }
        // The two ends name the same level. Their buckets differ when the window crosses an edge
        // that changes the shader's state without changing its level: a fade band's end meeting a
        // draw range's fade, for one. Between such edges the level draws whole while both ends
        // name only a fade bucket or nothing, so the level's own bucket must hold the copy too. A
        // source that both ends hide draws whole between them only inside a draw range that starts
        // above zero and ends within the window.
        if first == last {
            let same = starts_len == ends_len
                && starts[..starts_len]
                    .iter()
                    .all(|bucket| ends[..ends_len].contains(bucket));
            if !same || (starts_len == 0 && ends_len == 0 && range.start > 0.0) {
                each(first);
                let fade = links[first as usize].fade;
                if fade != NO_LINK && fade != first {
                    each(fade);
                }
                let before_fade = links[first_before as usize].fade;
                if before_fade != NO_LINK && before_fade != first {
                    each(before_fade);
                }
            }
            return;
        }
        let mut prev = first_before;
        // Each level that the walk passed on its way from the near answer to the far one can be
        // the shader's level, and its own bucket or a fade bucket of it or of the level before it
        // draws the source. Naming all of them keeps the shader's copy inside the slice however
        // the window's two decisions fall.
        let mut at = first;
        loop {
            each(at);
            let fade = links[at as usize].fade;
            if fade != NO_LINK && fade != at {
                each(fade);
            }
            let before_fade = links[prev as usize].fade;
            if before_fade != NO_LINK && before_fade != at {
                each(before_fade);
            }
            if at == last {
                return;
            }
            prev = at;
            at = links[at as usize].next;
            if at == NO_LINK {
                return;
            }
        }
    }

    /// The first link that a source of base bucket `home` walks: none for a rule without a
    /// factor, which keeps every source at its base level.
    #[inline(always)]
    fn first_link(&self, links: &[LevelLink], home: u32) -> u32 {
        if self.on() {
            links[home as usize].next
        } else {
            NO_LINK
        }
    }

    /// The buckets that a source draws at `distance` once the walk of its levels stopped at
    /// `level`, with `before` the level ahead of it: the level's bucket, its fading bands, its
    /// distance range and its hide distance.
    #[inline(always)]
    #[allow(clippy::too_many_arguments)]
    fn settle(
        &self,
        links: &[LevelLink],
        home: u32,
        level: u32,
        before: u32,
        scale: f32,
        radius: f32,
        distances: Distances,
        bias: f32,
        range: DrawRange,
    ) -> Picked {
        let new_fade = links[level as usize].fade;
        // A source outside its distance range draws nothing. Inside each edge of it, the share of
        // the pixels that the dither keeps grows to one, or falls to none, over the same band that
        // a level switch fades over. The range measures the camera's distance in every view.
        let distance = distances.camera;
        if distance < range.start || distance > range.end {
            return Picked::Hidden;
        }
        if new_fade != NO_LINK && self.band > 0.0 {
            if range.start > 0.0 && distance < range.start * (1.0 + self.band) {
                let t = (distance / range.start - 1.0) / self.band;
                return Picked::FadeIn {
                    bucket: new_fade,
                    t: t.max(0.0),
                };
            }
            if range.end.is_finite() && distance > range.end / (1.0 + self.band) {
                let inner = range.end / (1.0 + self.band);
                let t = (distance - inner) / (range.end - inner);
                return Picked::FadeOut {
                    old: new_fade,
                    t: t.clamp(0.0, 1.0),
                };
            }
        }
        let (new, old) = (new_fade, links[before as usize].fade);
        // A card level switches where the shader has already shrunk every card that it drops to
        // nothing, so both sides of the switch draw the same picture and it needs no band.
        let link = &links[level as usize];
        if level != home
            && self.band > 0.0
            && new != NO_LINK
            && old != NO_LINK
            && !link.at_once
            && link.switch != Switch::Cards
        {
            let switch = self.switch_distance(link, scale, radius, bias);
            let t = (distances.of(link.switch) / switch - 1.0) / self.band;
            if t < 1.0 {
                return Picked::Fade {
                    new,
                    old,
                    t: t.max(0.0),
                };
            }
        }
        // A bound that covers fewer pixels than the threshold draws nothing: the last level holds
        // no geometry. A mesh without levels has no such level. The band past the hide distance
        // thins the level out with the same dither, where the level or the one after it fades. Any
        // other level disappears at once, also where a distance range gives it a fading build.
        let hide = 2.0 * radius * self.bounds / if bias > 0.0 { bias } else { 1.0 };
        let distance = distances.error;
        if self.on() && links[home as usize].has_next() && radius > 0.0 && hide < distance {
            let fades = !link.at_once || (link.has_next() && !links[link.next as usize].at_once);
            if self.band > 0.0 && new != NO_LINK && fades {
                let t = (distance / hide - 1.0) / self.band;
                if t < 1.0 {
                    return Picked::FadeOut {
                        old: new,
                        t: t.max(0.0),
                    };
                }
            }
            return Picked::Hidden;
        }
        Picked::One(level)
    }
}

/// The distance at which a camera compares a level's error: the distance to the sphere's center
/// less [`LEVEL_RADIUS_SHARE`] of its radius, capped at [`LEVEL_NEAREST_SHARE`] times the distance
/// to its nearest point. The cap keeps a camera beside a large mesh measuring the surface below it
/// rather than a fraction of the mesh's size.
#[inline(always)]
fn level_distance(center: [f32; 3], radius: f32) -> f32 {
    let half = nearest(center, LEVEL_RADIUS_SHARE * radius);
    half.min(LEVEL_NEAREST_SHARE * nearest(center, radius))
}

/// The distance to the nearest point of a sphere at `center` of radius `radius`, at least
/// [`LEAST_DISTANCE`].
#[inline(always)]
fn nearest(center: [f32; 3], radius: f32) -> f32 {
    let length = (center[0] * center[0] + center[1] * center[1] + center[2] * center[2]).sqrt();
    (length - radius).max(LEAST_DISTANCE)
}

/// Steps of a card word's fade value, each way from 0.
const CARD_WORD_FADE: f32 = 32767.0;
/// Steps of a card word's keep share, from 0 to 1.
const CARD_WORD_KEEP: f32 = 65535.0;

/// The word that a source of a leaf-card mesh lists after its entry where the CPU culls: its fade
/// value in the low 16 bits, a signed whole number of [`CARD_WORD_FADE`] steps that stays off 0
/// for a fade that is not 0, and its keep share in the high 16 bits, in [`CARD_WORD_KEEP`] steps.
/// The mesh shaders read both from it.
#[inline(always)]
pub fn card_word(fade: f32, keep: f32) -> u32 {
    let steps = (fade.abs().min(1.0) * CARD_WORD_FADE)
        .round()
        .max(if fade != 0.0 { 1.0 } else { 0.0 });
    let fade = (if fade < 0.0 { -steps } else { steps }) as i16 as u16 as u32;
    let keep = (keep.clamp(0.0, 1.0) * CARD_WORD_KEEP).round() as u32;
    fade | (keep << 16)
}

/// The fade value and the keep share that a card word holds ([`card_word`]).
pub fn card_word_values(word: u32) -> (f32, f32) {
    let fade = f32::from(word as u16 as i16) / CARD_WORD_FADE;
    let keep = (word >> 16) as f32 / CARD_WORD_KEEP;
    (fade, keep)
}

/// The fade values that the new level and the old level of a band draw with: the new level keeps
/// the pixels whose dither value lies under `t`, and the old level the others. The sign tells the
/// shader which side it draws.
#[inline(always)]
pub fn fade_values(t: f32) -> (f32, f32) {
    (t.max(LEAST_FADE), -t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The culling shader writes the code with the same bits, and the levels debug view's shader
    /// reads them, so a change to the layout here must change both.
    #[test]
    fn the_shaders_write_and_read_the_level_code_with_these_bits() {
        let cull = include_str!("../../null3d-shaders/wgsl/cull.wgsl");
        for line in [
            format!("const LEVEL_CODE_LEVEL_MAX: u32 = {LEVEL_CODE_LEVEL_MAX}u;"),
            format!(
                "const LEVEL_CODE_HIDDEN: u32 = 1u << {}u;",
                LEVEL_CODE_HIDDEN.trailing_zeros()
            ),
            format!("const LEVEL_CODE_FADE_SHIFT: u32 = {LEVEL_CODE_FADE_SHIFT}u;"),
            format!("const LEVEL_CODE_FADE_MAX: u32 = {LEVEL_CODE_FADE_MAX}u;"),
            format!(
                "const LEVEL_CODE_NEGATIVE: u32 = 1u << {}u;",
                LEVEL_CODE_NEGATIVE.trailing_zeros()
            ),
        ] {
            assert!(cull.contains(&line), "cull.wgsl lacks `{line}`");
        }
        let view = include_str!("../../null3d-shaders/wgsl/debug_view.wgsl");
        for line in [
            format!("let level = in.level_code & {LEVEL_CODE_LEVEL_MAX}u;"),
            format!("(in.level_code & {LEVEL_CODE_HIDDEN}u) != 0u"),
            format!("(in.level_code >> {LEVEL_CODE_FADE_SHIFT}u) & {LEVEL_CODE_FADE_MAX}u"),
            format!(
                "(in.level_code & (1u << {}u)) == 0u",
                LEVEL_CODE_NEGATIVE.trailing_zeros()
            ),
        ] {
            assert!(view.contains(&line), "debug_view.wgsl lacks `{line}`");
        }
    }

    /// The levels debug view's shader reads the same bits, so a code round-trips through them.
    #[test]
    fn a_level_code_carries_its_level_hidden_mark_and_fade() {
        let code = level_code(3, false, 0.5);
        assert_eq!(code & LEVEL_CODE_LEVEL_MAX, 3);
        assert_eq!(code & LEVEL_CODE_HIDDEN, 0);
        assert_eq!(
            (code >> LEVEL_CODE_FADE_SHIFT) & LEVEL_CODE_FADE_MAX,
            32,
            "0.5 of the fade's bits"
        );
        assert_eq!(code & LEVEL_CODE_NEGATIVE, 0);
        let hid = level_code(0, true, 0.0);
        assert_eq!(hid & LEVEL_CODE_HIDDEN, LEVEL_CODE_HIDDEN);
        assert_eq!((hid >> LEVEL_CODE_FADE_SHIFT) & LEVEL_CODE_FADE_MAX, 0);
        let old = level_code(1, false, -1.0);
        assert_eq!((old >> LEVEL_CODE_FADE_SHIFT) & LEVEL_CODE_FADE_MAX, 63);
        assert_ne!(old & LEVEL_CODE_NEGATIVE, 0);
        // The deepest level keeps its own bits, clear of the hidden mark.
        let deepest = level_code(LEVEL_CODE_LEVEL_MAX, false, 0.0);
        assert_eq!(deepest & LEVEL_CODE_LEVEL_MAX, LEVEL_CODE_LEVEL_MAX);
        assert_eq!(deepest & LEVEL_CODE_HIDDEN, 0);
        // A fade past either end clamps to the code's own bits.
        assert_eq!(
            (level_code(0, false, 9.0) >> LEVEL_CODE_FADE_SHIFT) & LEVEL_CODE_FADE_MAX,
            63
        );
        assert_eq!(
            (level_code(0, false, -9.0) >> LEVEL_CODE_FADE_SHIFT) & LEVEL_CODE_FADE_MAX,
            63
        );
    }

    /// Buckets 0 to 3 are the levels of one mesh, with errors growing, and buckets 4 to 7 their
    /// fade buckets.
    fn links(errors: [f32; 4], fades: bool) -> Vec<LevelLink> {
        let mut links: Vec<LevelLink> = (0..4)
            .map(|k| LevelLink {
                value: errors[k],
                switch: Switch::Error,
                next: if k < 3 { k as u32 + 1 } else { NO_LINK },
                fade: if fades { 4 + k as u32 } else { NO_LINK },
                ..LevelLink::NONE
            })
            .collect();
        links.extend([LevelLink::NONE; 4]);
        links
    }

    /// The levels of one mesh, each given by `measure` with `values`.
    fn links_by(values: [f32; 3], switch: Switch, fades: bool) -> Vec<LevelLink> {
        let mut links: Vec<LevelLink> = (0..4)
            .map(|k| LevelLink {
                value: if k == 0 { 0.0 } else { values[k - 1] },
                switch,
                next: if k < 3 { k as u32 + 1 } else { NO_LINK },
                fade: if fades { 4 + k as u32 } else { NO_LINK },
                ..LevelLink::NONE
            })
            .collect();
        links.extend([LevelLink::NONE; 4]);
        links
    }

    /// Picks without a distance range, for a source of world radius `radius`.
    fn pick_r(rule: &LevelRule, links: &[LevelLink], radius: f32, distance: f32) -> Picked {
        rule.pick(links, 0, 1.0, radius, distance, 1.0, DrawRange::NONE)
    }

    /// Picks without a distance range, for a source whose world radius is half a meter.
    fn pick(rule: &LevelRule, links: &[LevelLink], distance: f32) -> Picked {
        pick_r(rule, links, 0.5, distance)
    }

    #[test]
    fn the_coarsest_level_whose_error_is_under_the_threshold_draws() {
        // A view 1,000 pixels high and 90 degrees high, threshold 1 pixel: factor 500.
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        assert_eq!(rule.factor, 500.0);
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // Level 1 switches in past 5 m, level 2 past 20 m and level 3 past 100 m. The bound's
        // diameter covers a pixel only past 500 m, so every case draws a level.
        let cases = [
            (1.0, 0),
            (4.99, 0),
            (5.01, 1),
            (19.9, 1),
            (20.1, 2),
            (99.0, 2),
            (101.0, 3),
        ];
        for (distance, level) in cases {
            assert_eq!(
                pick(&rule, &links, distance),
                Picked::One(level),
                "{distance}"
            );
        }
        // Twice the scale doubles every switch distance.
        assert_eq!(
            rule.pick(&links, 0, 2.0, 0.5, 9.9, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
        assert_eq!(
            rule.pick(&links, 0, 2.0, 0.5, 10.1, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
    }

    #[test]
    fn a_level_given_by_distance_switches_at_that_distance_whatever_the_screen() {
        let links = links_by([20.0, 40.0, 80.0], Switch::Distance, false);
        // A distance measures meters for a source of scale 1, so a taller screen changes nothing.
        let small = LevelRule::new(1080.0, 1.0, false, 1.0, 0.0);
        let tall = LevelRule::new(2160.0, 1.0, false, 1.0, 0.0);
        for rule in [small, tall] {
            assert_eq!(pick(&rule, &links, 19.0), Picked::One(0));
            assert_eq!(pick(&rule, &links, 21.0), Picked::One(1));
            assert_eq!(pick(&rule, &links, 45.0), Picked::One(2));
            assert_eq!(pick(&rule, &links, 90.0), Picked::One(3));
        }
        // The scale multiplies the switch distances, so at twice the scale 45 m lies past the
        // first switch only, and a bias above 1 switches nearer.
        assert_eq!(
            small.pick(&links, 0, 2.0, 0.5, 45.0, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
        assert_eq!(
            small.pick(&links, 0, 1.0, 0.5, 45.0, 2.0, DrawRange::NONE),
            Picked::One(3)
        );
    }

    #[test]
    fn a_level_given_by_coverage_switches_where_the_bounds_cover_that_much_of_the_screen() {
        // A view 1,080 pixels high with a 90 degree vertical field of view: P[1][1] is 1.
        let links = links_by([0.25, 0.1, 0.04], Switch::Coverage, false);
        let rule = LevelRule::new(1080.0, 1.0, false, 1.0, 0.0);
        // A world radius of 2 m covers a quarter of the height at 8 m: 2 × 1 / 0.25.
        let sphere = |distance: f32| [0.0, 0.0, -(distance + 2.0)];
        let case = |distance: f32| {
            rule.pick(
                &links,
                0,
                1.0,
                2.0,
                rule.distance(sphere(distance), 2.0),
                1.0,
                DrawRange::NONE,
            )
        };
        assert_eq!(case(7.0), Picked::One(0));
        assert_eq!(case(9.0), Picked::One(1));
        assert_eq!(case(25.0), Picked::One(2));
        assert_eq!(case(60.0), Picked::One(3));
        // A taller screen does not move a switch that is measured by coverage.
        let tall = LevelRule::new(2160.0, 1.0, false, 1.0, 0.0);
        let far = tall.pick(
            &links,
            0,
            1.0,
            2.0,
            tall.distance(sphere(9.0), 2.0),
            1.0,
            DrawRange::NONE,
        );
        assert_eq!(far, Picked::One(1));
        // An orthographic view compares coverage with 1: a draw distance of 1 and a radius that
        // covers less than a quarter of the screen passes the first switch, and a radius that
        // covers more keeps the base level.
        let flat = LevelRule::new(1080.0, 1.0, true, 1.0, 0.0);
        assert_eq!(
            flat.pick(&links, 0, 1.0, 0.2, 1.0, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
        assert_eq!(
            flat.pick(&links, 0, 1.0, 3.0, 1.0, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
    }

    #[test]
    fn the_distance_runs_to_the_nearest_point_of_the_bounds() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        // A sphere of radius 2 m centered 5 m away has its nearest point 3 m away.
        assert_eq!(rule.distance([3.0, 4.0, 0.0], 2.0), 3.0);
        // A sphere that reaches past the camera measures the least distance.
        assert_eq!(rule.distance([0.5, 0.0, 0.0], 2.0), LEAST_DISTANCE);
        assert_eq!(rule.distance([-1.0, 0.0, 0.0], 2.0), LEAST_DISTANCE);
        // An orthographic camera measures the distance to the nearest point too, which a draw
        // range or a level given by a distance compares.
        let flat = LevelRule::new(1000.0, 0.2, true, 1.0, 0.0);
        assert_eq!(flat.distance([1e5, 0.0, 0.0], 1e4), 9.0e4);
    }

    #[test]
    fn a_large_object_switches_by_a_point_halfway_into_its_bounds() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // Level 1 switches in at a level distance of 5 m. A sphere of radius 4 m measures to its
        // center less 2 m: centered at 7 m it measures 5 m, and at 7.1 m it measures 5.1 m.
        let near = rule.distances([0.0, 0.0, -7.0], 4.0);
        assert_eq!(
            rule.pick(&links, 0, 1.0, 4.0, near, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
        let far = rule.distances([0.0, 0.0, -7.1], 4.0);
        assert_eq!(
            rule.pick(&links, 0, 1.0, 4.0, far, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
    }

    #[test]
    fn a_camera_beside_a_large_mesh_measures_the_surface_below_it() {
        let rule = LevelRule::new(1080.0, 1.732, false, 1.0, 0.0);
        // A ground 2 km across has a radius of about 1414 m and a half radius of 707 m. A camera
        // 1,000 m from its centre stands on the surface, where the half-radius measure would be
        // 293 m. The nearest point beside the camera keeps the level distance at the least.
        let ground = rule.error_distance([1000.0, 1.7, 0.0], 1_414.2);
        assert!(ground < 0.01, "a camera on the ground measures {ground} m");
        // Outside the sphere the cap is twice the distance to the nearest point.
        let outside = rule.error_distance([2000.0, 0.0, 0.0], 1_414.2);
        assert!(
            (outside - 2.0 * (2000.0 - 1_414.2)).abs() < 0.01,
            "{outside}"
        );
        // A small sphere keeps the half-radius measure: radius 4 m centred 7 m away measures 5 m.
        assert_eq!(rule.error_distance([0.0, 0.0, -7.0], 4.0), 5.0);
    }

    #[test]
    fn errors_measure_halfway_into_the_bounds_and_hand_set_distances_to_the_nearest_point() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        // A sphere of radius 2 m centered 5 m away: its nearest point lies 3 m away, and its level
        // distance, to the center less half the radius, 4 m.
        let at = rule.distances([3.0, 4.0, 0.0], 2.0);
        assert_eq!((at.camera, at.error), (3.0, 4.0));
        assert_eq!(at.of(Switch::Error), 4.0);
        assert_eq!(at.of(Switch::Distance), 3.0);
        assert_eq!(at.of(Switch::Coverage), 3.0);
        // A camera near the sphere's middle measures the least distance, so the source keeps its
        // base level.
        assert_eq!(rule.error_distance([0.5, 0.0, 0.0], 2.0), LEAST_DISTANCE);
        // A tree of patches keeps the nearest point, so a child is never measured farther than
        // its parent.
        assert_eq!(rule.patch_distance([3.0, 4.0, 0.0], 2.0), 3.0);
        // An orthographic camera measures the nearest point for a distance or a range, and 1 for
        // an error, whose pixels do not shrink with distance.
        let flat = LevelRule::new(1000.0, 0.2, true, 1.0, 0.0);
        let far = flat.distances([1e5, 0.0, 0.0], 1e4);
        assert_eq!((far.camera, far.error), (9.0e4, 1.0));
    }

    #[test]
    fn a_larger_threshold_or_a_lower_render_height_picks_coarser_levels() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        let full = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let half = LevelRule::new(500.0, 1.0, false, 1.0, 0.0);
        let coarse = LevelRule::new(1000.0, 1.0, false, 2.0, 0.0);
        assert_eq!(pick(&full, &links, 12.0), Picked::One(1));
        assert_eq!(pick(&half, &links, 12.0), Picked::One(2));
        assert_eq!(pick(&coarse, &links, 12.0), Picked::One(2));
    }

    #[test]
    fn an_orthographic_view_picks_by_scale_alone() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // A view 10 m high on 1,000 pixels: P[1][1] is 0.2, so 100 pixels a meter at threshold 1.
        let rule = LevelRule::new(1000.0, 0.2, true, 1.0, 0.0);
        let at = rule.distances([1e5, 0.0, 0.0], 1.0);
        // The camera's distance to the sphere is far, and its error distance stays 1, since an
        // orthographic camera's pixels do not shrink with distance.
        assert_eq!((at.camera, at.error), (1e5 - 1.0, 1.0));
        // An error passes while it covers less than a pixel: level 1's 1 cm covers exactly one
        // pixel at scale 1, so the base level draws, and half a pixel at scale 0.5.
        let cases = [(1.0, 0), (0.5, 1), (0.2, 2), (0.04, 3)];
        for (scale, level) in cases {
            assert_eq!(
                rule.pick(&links, 0, scale, 1.0, at, 1.0, DrawRange::NONE),
                Picked::One(level),
                "{scale}"
            );
        }
    }

    #[test]
    fn an_orthographic_view_uses_the_nearest_point_for_a_range_and_a_distance_level() {
        let rule = LevelRule::new(1000.0, 0.2, true, 1.0, 0.0);
        // A sphere of radius 2 m 10 m from the camera has its nearest point 8 m away.
        let at = rule.distances([0.0, 0.0, -10.0], 2.0);
        assert_eq!(at.camera, 8.0);
        // A band that starts at 8 m draws it. Measured as 1, the band would hide it everywhere.
        let range = DrawRange {
            start: 8.0,
            end: 120.0,
        };
        let errors = links([0.0, 100.0, 200.0, 300.0], false);
        assert_eq!(
            rule.pick(&errors, 0, 1.0, 2.0, at, 1.0, range),
            Picked::One(0)
        );
        // A level given by a distance of 6 m switches in past 6 m, so it draws at 8 m and not at
        // the 5 m of a nearer sphere.
        let by_distance = links_by([6.0, 20.0, 100.0], Switch::Distance, false);
        assert_eq!(
            rule.pick(&by_distance, 0, 1.0, 2.0, at, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
        let close = rule.distances([0.0, 0.0, -7.0], 2.0);
        assert_eq!(close.camera, 5.0);
        assert_eq!(
            rule.pick(&by_distance, 0, 1.0, 2.0, close, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
    }

    #[test]
    fn a_bias_moves_every_switch_and_the_hide_distance_together() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // Level 1 switches in past 5 m at a bias of 1: past 2.5 m at 2, and past 10 m at 0.5.
        // Level 2 switches in past 20 m at a bias of 1, and past 10 m at 2.
        let cases = [
            (12.0, 1.0, 1),
            (12.0, 2.0, 2),
            (25.0, 1.0, 2),
            (25.0, 0.5, 1),
        ];
        for (distance, bias, level) in cases {
            assert_eq!(
                rule.pick(&links, 0, 1.0, 0.5, distance, bias, DrawRange::NONE),
                Picked::One(level)
            );
        }
        // A bound covers a pixel past 1,000 m at a bias of 1, so a bias of 2 hides it at 600 m.
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, 600.0, 1.0, DrawRange::NONE),
            Picked::One(3)
        );
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, 600.0, 2.0, DrawRange::NONE),
            Picked::Hidden
        );
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, 1_500.0, 1.0, DrawRange::NONE),
            Picked::Hidden
        );
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, 1_500.0, 0.5, DrawRange::NONE),
            Picked::One(3)
        );
    }

    /// A camera's rule with a factor, 1,000 pixels high and 90 degrees high: factor 500.
    fn camera_rule() -> LevelRule {
        LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND)
    }

    /// The rule of a light's own view through `lens`. A tile keeps its depth while the camera
    /// moves, so its casters' cards follow the tile's own texels.
    #[test]
    fn a_light_view_thins_cards_by_its_own_texels() {
        let lens = LightLens::Parallel { texel: 0.02 };
        let light = LevelRule::for_light(&camera_rule(), lens, 1.0);
        let own = light.with_light_cards(lens, 12.0);
        assert!(
            (own.cards - 1.0 / (0.02 * 12.0)).abs() < 1e-5,
            "{}",
            own.cards
        );
        // A start of 0 keeps every card, and so does a view whose rule is off.
        assert_eq!(own.with_light_cards(lens, 0.0).cards, 0.0);
        let off = LevelRule::new(0.0, 1.0, false, 1.0, 0.0);
        assert_eq!(off.with_light_cards(lens, 12.0).cards, 0.0);
    }

    #[test]
    fn the_sun_draws_a_level_that_lies_flat_to_it_at_every_distance() {
        let mut links = links([0.0, 0.01, 0.04, 0.2], true);
        links[1].switch = Switch::ErrorFlatToSun;
        assert_eq!(Switch::from_bits(4), Switch::ErrorFlatToSun);
        // An error of 1 cm covers more than a texel of each view, so a light draws the base level of
        // a set whose levels are given by their errors alone, and the lamp does so here.
        let parallel = LightLens::Parallel { texel: 0.001 };
        let point = LightLens::Point {
            eye: [0.0, 1.0, 0.0],
            texel: 0.0001,
        };
        for (lens, level) in [(parallel, 1), (point, 0)] {
            let light = LevelRule::for_light(&camera_rule(), lens, 1.0);
            for camera in [2.0, 9.0, 40.0] {
                let at = light.distances([0.0, 0.0, -camera], 0.5);
                let picked = light.pick(&links, 0, 1.0, 0.5, at, 1.0, DrawRange::NONE);
                assert_eq!(picked, Picked::One(level), "{lens:?} at {camera} m");
            }
        }
        // A camera reads the same level's error, past 5 m.
        assert_eq!(pick(&camera_rule(), &links, 4.0), Picked::One(0));
        assert_eq!(pick(&camera_rule(), &links, 8.0), Picked::One(1));
    }

    #[test]
    fn an_orthographic_light_picks_by_its_texels_wherever_the_camera_is() {
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        // Texels of 2 cm at a threshold of one texel: an error under 2 cm passes.
        let light = LevelRule::for_light(&camera_rule(), LightLens::Parallel { texel: 0.02 }, 1.0);
        assert_eq!(light.factor, 50.0);
        assert_eq!(light.band, 0.0, "a shadow view draws no fading band");
        for camera in [0.5, 5.0, 50.0, 500.0] {
            let at = light.distances([0.0, 0.0, -camera - 0.5], 0.5);
            assert_eq!(at.error, 1.0);
            // Level 1's 1 cm passes and level 2's 4 cm does not, at every camera distance.
            assert_eq!(
                light.pick(&links, 0, 1.0, 0.5, at, 1.0, DrawRange::NONE),
                Picked::One(1),
                "{camera}"
            );
        }
        // Texels of 5 cm, or a threshold of 2.5 texels of 2 cm, pass level 2's 4 cm, and not level
        // 3's 20 cm.
        let coarse = LevelRule::for_light(&camera_rule(), LightLens::Parallel { texel: 0.05 }, 1.0);
        let double = LevelRule::for_light(&camera_rule(), LightLens::Parallel { texel: 0.02 }, 2.5);
        for rule in [coarse, double] {
            let at = rule.distances([0.0, 0.0, -10.0], 0.5);
            assert_eq!(
                rule.pick(&links, 0, 1.0, 0.5, at, 1.0, DrawRange::NONE),
                Picked::One(2)
            );
        }
    }

    #[test]
    fn a_light_hides_a_caster_that_covers_fewer_texels_than_the_threshold() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        let light = LevelRule::for_light(&camera_rule(), LightLens::Parallel { texel: 0.02 }, 1.0);
        // A diameter of 2 cm covers one texel; 1.8 cm covers fewer, whatever the camera's distance.
        for camera in [1.0, 1000.0] {
            let at = |radius: f32| light.distances([0.0, 0.0, -camera], radius);
            assert_ne!(
                light.pick(&links, 0, 1.0, 0.01, at(0.01), 1.0, DrawRange::NONE),
                Picked::Hidden
            );
            assert_eq!(
                light.pick(&links, 0, 1.0, 0.009, at(0.009), 1.0, DrawRange::NONE),
                Picked::Hidden
            );
        }
    }

    #[test]
    fn a_lights_ranges_and_hand_set_distances_follow_the_camera() {
        let light = LevelRule::for_light(&camera_rule(), LightLens::Parallel { texel: 0.02 }, 1.0);
        // A distance range measures the camera's distance in a light's view too.
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        let range = DrawRange::new(10.0, 20.0);
        let at = |camera: f32| light.distances([0.0, 0.0, -camera - 0.5], 0.5);
        assert_eq!(
            light.pick(&links, 0, 1.0, 0.5, at(5.0), 1.0, range),
            Picked::Hidden
        );
        assert_eq!(
            light.pick(&links, 0, 1.0, 0.5, at(15.0), 1.0, range),
            Picked::One(1)
        );
        assert_eq!(
            light.pick(&links, 0, 1.0, 0.5, at(25.0), 1.0, range),
            Picked::Hidden
        );
        // A level given by a distance switches at the camera's distance, as its author set it.
        let by_distance = links_by([20.0, 40.0, 80.0], Switch::Distance, false);
        assert_eq!(
            light.pick(&by_distance, 0, 1.0, 0.5, at(19.0), 1.0, DrawRange::NONE),
            Picked::One(0)
        );
        assert_eq!(
            light.pick(&by_distance, 0, 1.0, 0.5, at(45.0), 1.0, DrawRange::NONE),
            Picked::One(2)
        );
    }

    #[test]
    fn a_perspective_light_measures_from_the_light() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // A light 100 m from the camera, with texels 1 mm wide a meter from it: an error passes
        // while it covers less than a millimeter for each meter from the light.
        let eye = [100.0, 0.0, 0.0];
        let lens = LightLens::Point { eye, texel: 0.001 };
        let light = LevelRule::for_light(&camera_rule(), lens, 1.0);
        // A source next to the camera, 100 m from the light, passes level 2's 4 cm, and the same
        // source 15 m from the light passes level 1's 1 cm alone.
        let far = light.distances([0.0, 0.0, 0.0], 0.5);
        assert!((far.error - 99.5).abs() < 1e-3, "{far:?}");
        assert_eq!(
            light.pick(&links, 0, 1.0, 0.5, far, 1.0, DrawRange::NONE),
            Picked::One(2)
        );
        let near = light.distances([85.0, 0.0, 0.0], 0.5);
        assert_eq!(
            light.pick(&links, 0, 1.0, 0.5, near, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
        assert_eq!(light.measure_uniform(), [100.0, 0.0, 0.0, 2.0]);
    }

    #[test]
    fn a_light_draws_the_base_level_where_the_camera_or_the_threshold_turns_levels_off() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        let lens = LightLens::Parallel { texel: 0.02 };
        let off = LevelRule::new(1000.0, 1.0, false, 0.0, 0.0);
        for rule in [
            LevelRule::for_light(&off, lens, 1.0),
            LevelRule::for_light(&camera_rule(), lens, 0.0),
        ] {
            assert!(!rule.on());
            let at = rule.distances([0.0, 0.0, -500.0], 0.5);
            assert_eq!(
                rule.pick(&links, 0, 1.0, 0.5, at, 1.0, DrawRange::NONE),
                Picked::One(0)
            );
        }
    }

    #[test]
    fn a_rule_without_a_factor_draws_the_base_level() {
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        let off = LevelRule::new(1000.0, 1.0, false, 0.0, FADE_BAND);
        assert!(!off.on());
        assert_eq!(pick(&off, &links, 1e9), Picked::One(0));
        // Without a factor, a distance range still hides a source outside it.
        let far = DrawRange::new(0.0, 100.0);
        assert_eq!(
            off.pick(&links, 0, 1.0, 1.0, 200.0, 1.0, far),
            Picked::Hidden
        );
    }

    #[test]
    fn the_band_past_a_switch_fades_from_the_old_level_to_the_new() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        // Level 1 switches in at 5 m, and its band runs the share of that distance past it.
        let switch_distance = 5.0;
        let band_end = switch_distance * (1.0 + FADE_BAND);
        let middle = (switch_distance + band_end) / 2.0;
        assert_eq!(pick(&rule, &links, switch_distance - 0.1), Picked::One(0));
        let Picked::Fade { new, old, t } = pick(&rule, &links, middle) else {
            panic!("no fade in the band");
        };
        assert_eq!((new, old), (5, 4));
        assert!((t - 0.5).abs() < 1e-4);
        assert_eq!(pick(&rule, &links, band_end + 0.01), Picked::One(1));
        // Level 2's band, past 20 m, fades from level 1.
        let Picked::Fade { new, old, .. } = pick(&rule, &links, 20.5) else {
            panic!("no fade at 20.5 m");
        };
        assert_eq!((new, old), (6, 5));
        // Without fade buckets, or without a band, levels switch at once.
        let still = links_without_fades();
        assert_eq!(pick(&rule, &still, 5.375), Picked::One(1));
        let no_band = LevelRule { band: 0.0, ..rule };
        assert_eq!(pick(&no_band, &links, 5.375), Picked::One(1));
        let (new, old) = fade_values(0.0);
        assert!(new > 0.0 && old == 0.0);
    }

    #[test]
    fn a_level_that_takes_over_at_once_keeps_the_fade_of_the_draw_range() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let mut links = links([0.0, 0.01, 0.04, 0.2], true);
        links[1].at_once = true;
        // Level 1 has a fade bucket and takes over whole. Level 2 still fades from it.
        assert_eq!(pick(&rule, &links, 5.2), Picked::One(1));
        assert!(matches!(
            pick(&rule, &links, 20.5),
            Picked::Fade { new: 6, old: 5, .. }
        ));
        // The edge of a draw range inside level 1 thins it out through that fade bucket.
        let range = DrawRange::new(0.0, 10.0);
        let at = |distance: f32| rule.pick(&links, 0, 1.0, 1.0, distance, 1.0, range);
        assert_eq!(at(8.0), Picked::One(1));
        assert!(matches!(at(9.9), Picked::FadeOut { old: 5, .. }));
        // The culling shader reads the flag beside the measure.
        assert_eq!(links[1].switch_word(), AT_ONCE | Switch::Error as u32);
        assert_eq!(links[2].switch_word(), Switch::Error as u32);
    }

    fn links_without_fades() -> Vec<LevelLink> {
        links([0.0, 0.01, 0.04, 0.2], false)
    }

    #[test]
    fn a_measured_bands_error_span_scales_with_the_governed_threshold() {
        // A level's error covers the governed threshold in pixels at its switch, and the band
        // hands over while the error falls by the band's share of that. A larger threshold shows a
        // larger error, so the pixels the band spans grow with it.
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        let span = |threshold: f32| {
            let rule = LevelRule::new(1000.0, 1.0, false, threshold, FADE_BAND);
            let switch = rule.switch_distance(&links[1], 1.0, 0.5, 1.0);
            let band_end = switch * (1.0 + FADE_BAND);
            // The rule compares an error of `e` through `e × scale × height × P11 / (2 × distance)`,
            // which is the pixels the error covers.
            let pixels = |distance: f32| links[1].value * 1000.0 / (2.0 * distance);
            (pixels(switch) - pixels(band_end), pixels(switch))
        };
        let (two_pixels, at_two) = span(2.0);
        let (four_pixels, at_four) = span(4.0);
        let (eight_pixels, at_eight) = span(8.0);
        assert!((at_two - 2.0).abs() < 1e-4, "{at_two}");
        assert!((at_four - 4.0).abs() < 1e-4, "{at_four}");
        assert!((at_eight - 8.0).abs() < 1e-4, "{at_eight}");
        assert!((four_pixels - 2.0 * two_pixels).abs() < 1e-4);
        assert!((eight_pixels - 2.0 * four_pixels).abs() < 1e-4);
        assert!(eight_pixels > four_pixels && four_pixels > two_pixels);
    }

    #[test]
    fn a_measured_bands_fade_leaves_the_level_choice_alone() {
        // The band changes only the hand-over: the level picked inside it is the level the same
        // rule picks where the set takes no fade buckets.
        let banded = links([0.0, 0.01, 0.04, 0.2], true);
        let plain = links_without_fades();
        let rule = LevelRule::new(1000.0, 1.0, false, 4.0, FADE_BAND);
        let switch = rule.switch_distance(&banded[1], 1.0, 0.5, 1.0);
        let middle = switch * (1.0 + FADE_BAND / 2.0);
        let picked = pick(&rule, &banded, middle);
        let Picked::Fade { new, old, t } = picked else {
            panic!("no fade in the band");
        };
        assert_eq!((new, old), (5, 4));
        assert!((t - 0.5).abs() < 1e-4);
        assert_eq!(pick(&rule, &plain, middle), Picked::One(1));
        // Past the band both pick the same level, with or without fade buckets.
        let past = switch * (1.0 + FADE_BAND) + 0.01;
        assert_eq!(pick(&rule, &banded, past), Picked::One(1));
        assert_eq!(pick(&rule, &plain, past), Picked::One(1));
    }

    #[test]
    fn a_bucket_without_levels_draws_itself() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let links = [LevelLink::NONE; 2];
        assert_eq!(
            rule.pick(&links, 1, 1.0, 1.0, 1e9, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
    }

    #[test]
    fn a_bound_that_covers_less_than_the_threshold_draws_nothing() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // A world diameter of 2 m covers 1,000 / distance pixels: one pixel at 1,000 m.
        assert_eq!(pick_r(&rule, &links, 1.0, 999.0), Picked::One(3));
        assert_eq!(pick_r(&rule, &links, 1.0, 1_001.0), Picked::Hidden);
        // A bound of no radius has no size to test, and a mesh without levels has no hidden level.
        assert_eq!(
            rule.pick(&links, 0, 1.0, 0.0, 1e9, 1.0, DrawRange::NONE),
            Picked::One(3)
        );
        let plain = [LevelLink::NONE; 2];
        assert_eq!(
            rule.pick(&plain, 1, 1.0, 1.0, 1e9, 1.0, DrawRange::NONE),
            Picked::One(1)
        );
    }

    #[test]
    fn the_hide_distance_follows_the_threshold_and_the_render_height() {
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        // A threshold of two pixels halves the factor, so the bound hides at half the distance.
        let full = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let low = LevelRule::new(1000.0, 1.0, false, 2.0, 0.0);
        let half = LevelRule::new(500.0, 1.0, false, 1.0, 0.0);
        assert_eq!(pick_r(&full, &links, 1.0, 501.0), Picked::One(3));
        assert_eq!(pick_r(&low, &links, 1.0, 501.0), Picked::Hidden);
        assert_eq!(pick_r(&half, &links, 1.0, 501.0), Picked::Hidden);
    }

    #[test]
    fn the_band_past_the_hide_distance_thins_the_level_out() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        // The coarsest level's fade bucket draws the dither's share near the hide distance of
        // 1,000 m, and nothing past the band.
        let hide = 1_000.0;
        let middle = hide * (1.0 + FADE_BAND / 2.0);
        let Picked::FadeOut { old, t } = pick_r(&rule, &links, 1.0, middle) else {
            panic!("no fade out in the band");
        };
        assert_eq!(old, 7);
        assert!((t - 0.5).abs() < 1e-4);
        assert_eq!(
            pick_r(&rule, &links, 1.0, hide * (1.0 + FADE_BAND) + 0.1),
            Picked::Hidden
        );
        // Without a band or a fading build, the source hides at once.
        let no_band = LevelRule { band: 0.0, ..rule };
        assert_eq!(pick_r(&no_band, &links, 1.0, hide + 0.1), Picked::Hidden);
        assert_eq!(
            pick_r(&rule, &links_without_fades(), 1.0, hide + 0.1),
            Picked::Hidden
        );
    }

    #[test]
    fn a_level_that_takes_over_at_once_hides_at_once_under_a_draw_range() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        // A draw range that ends far past the hide distance of 1,000 m gives each level a fade
        // bucket.
        let range = DrawRange::new(0.0, 5_000.0);
        let past_hide = |links: &[LevelLink]| rule.pick(links, 0, 1.0, 1.0, 1_040.0, 1.0, range);
        let mut links = links([0.0, 0.01, 0.04, 0.2], true);
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, 999.0, 1.0, range),
            Picked::One(3)
        );
        assert!(matches!(past_hide(&links), Picked::FadeOut { old: 7, .. }));
        links[3].at_once = true;
        assert_eq!(past_hide(&links), Picked::Hidden);
        // A level whose next level fades has the fading build of its own accord, so it thins out.
        // The next switch lies past the hide distance here.
        links[2].at_once = true;
        links[3].at_once = false;
        links[3].value = 4.0;
        assert!(matches!(past_hide(&links), Picked::FadeOut { old: 6, .. }));
        links[3].at_once = true;
        assert_eq!(past_hide(&links), Picked::Hidden);
    }

    #[test]
    fn an_orthographic_view_hides_a_bound_that_covers_less_than_a_pixel() {
        // A view 10 m high on 1,000 pixels draws 100 pixels a meter at a threshold of one pixel.
        let rule = LevelRule::new(1000.0, 0.2, true, 1.0, 0.0);
        let links = links([0.0, 0.01, 0.04, 0.2], false);
        let at = rule.distances([1e5, 0.0, 0.0], 0.005);
        // The error distance stays 1 for an orthographic camera.
        assert_eq!(at.error, 1.0);
        // A diameter of 1 cm covers exactly one pixel, and 9.8 mm covers under it. The base level
        // draws at a scale of 1, where level 1's error covers exactly a pixel too.
        assert_eq!(
            rule.pick(&links, 0, 1.0, 0.005, at, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
        assert_eq!(
            rule.pick(&links, 0, 1.0, 0.0049, at, 1.0, DrawRange::NONE),
            Picked::Hidden
        );
    }

    #[test]
    fn a_share_of_the_height_moves_errors_and_cards_and_leaves_small_bounds() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.08).with_cards(1000.0, 12.0);
        let half = LevelRule::new(500.0, 1.0, false, 1.0, 0.08).with_cards(500.0, 12.0);
        let shared = LevelRule {
            bounds: rule.factor,
            ..half
        };
        assert_eq!(rule.at_share(0.5), shared);
        assert_eq!(rule.at_share(1.0), rule);
    }

    #[test]
    fn a_distance_range_hides_a_source_outside_it_and_fades_at_each_edge() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        // Every distance below the first switch, 5 m, so the base level draws and its fade
        // bucket is the one at 4.
        let range = DrawRange::new(1.0, 3.0);
        let at = |distance: f32| rule.pick(&links, 0, 1.0, 0.5, distance, 1.0, range);
        // Outside the range, nothing draws.
        assert_eq!(at(0.9), Picked::Hidden);
        assert_eq!(at(3.1), Picked::Hidden);
        // At the start edge, the share kept grows from nothing to everything.
        let Picked::FadeIn { bucket, t } = at(1.04) else {
            panic!("no fade in at the start edge");
        };
        assert_eq!(bucket, 4);
        assert!((t - 0.5).abs() < 1e-4);
        assert_eq!(at(1.0 + FADE_BAND + 0.1), Picked::One(0));
        // At the end edge, the share kept falls from everything to nothing.
        let inner = 3.0 / (1.0 + FADE_BAND);
        let Picked::FadeOut { old, t } = at((inner + 3.0) / 2.0) else {
            panic!("no fade out at the end edge");
        };
        assert_eq!(old, 4);
        assert!((t - 0.5).abs() < 1e-4);
        assert_eq!(at(inner - 0.1), Picked::One(0));
        // Without a fading band, both edges cut at once.
        let hard = LevelRule { band: 0.0, ..rule };
        assert_eq!(
            hard.pick(&links, 0, 1.0, 0.5, 1.04, 1.0, range),
            Picked::One(0)
        );
        assert_eq!(
            hard.pick(&links, 0, 1.0, 0.5, (inner + 3.0) / 2.0, 1.0, range),
            Picked::One(0)
        );
        // A mesh without levels needs no fade bucket to hide outside its range.
        let plain = [LevelLink::NONE; 2];
        assert_eq!(
            rule.pick(&plain, 0, 1.0, 1.0, 4.0, 1.0, range),
            Picked::Hidden
        );
        assert_eq!(
            rule.pick(&plain, 0, 1.0, 1.0, 2.0, 1.0, range),
            Picked::One(0)
        );
    }

    #[test]
    fn a_range_with_a_hidden_start_keeps_the_source_at_its_own_level() {
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, FADE_BAND);
        let links = links([0.0, 0.01, 0.04, 0.2], true);
        // A source that draws from 100 m to 1,000 m picks its level by the same rule, and its
        // start edge fades that level in.
        let range = DrawRange::new(100.0, 1_000.0);
        let Picked::FadeIn { bucket, .. } = rule.pick(&links, 0, 1.0, 0.5, 101.0, 1.0, range)
        else {
            panic!("no fade in at 101 m");
        };
        assert_eq!(bucket, 7);
    }

    /// Two switches inside the count's slack window: the span names the level between them, which
    /// the shader draws at a distance between the two ends while neither end names it.
    #[test]
    fn a_pick_span_names_the_level_between_two_switches() {
        let links = [
            LevelLink {
                value: 0.0,
                switch: Switch::Distance,
                next: 1,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 10.0,
                switch: Switch::Distance,
                next: 2,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
            LevelLink {
                value: 10.01,
                switch: Switch::Distance,
                next: NO_LINK,
                fade: NO_LINK,
                ..LevelLink::NONE
            },
        ];
        let rule = LevelRule::new(1000.0, 1.0, false, 1.0, 0.0);
        let distance = 10.005;
        let (near, far) = (
            Distances::from(distance * (1.0 - 1.0e-3)),
            Distances::from(distance * (1.0 + 1.0e-3)),
        );
        assert_eq!(
            rule.pick(&links, 0, 1.0, 1.0, distance, 1.0, DrawRange::NONE),
            Picked::One(1),
            "the shader draws the level between the two switches"
        );
        let mut span = Vec::new();
        rule.pick_span(
            &links,
            0,
            1.0,
            1.0,
            near,
            far,
            1.0,
            DrawRange::NONE,
            false,
            |bucket| span.push(bucket),
        );
        assert!(
            span.contains(&1),
            "the span leaves out the level that the shader draws: {span:?}"
        );
        // The premise: neither end of the window names level 1 on its own.
        let ends: Vec<u32> = [near, far]
            .into_iter()
            .flat_map(|at| {
                let (entries, len) = rule
                    .pick(&links, 0, 1.0, 1.0, at, 1.0, DrawRange::NONE)
                    .entries(0, false, |_| false);
                entries[..len]
                    .iter()
                    .map(|entry| entry.bucket)
                    .collect::<Vec<_>>()
            })
            .collect();
        assert!(
            !ends.contains(&1),
            "the window's ends name the level already: {ends:?}"
        );
    }

    /// The count of a level's copies picks at both edges of its slack in one walk. Over random
    /// chains of levels, rules, ranges and distances, the walk must give exactly what two picks
    /// give, fading amounts included.
    #[test]
    fn one_walk_picks_what_two_picks_give_at_both_distances() {
        let mut state = 0x9e37_79b9_u32;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            f32::from(u16::try_from(state >> 16).unwrap()) / f32::from(u16::MAX)
        };
        let switches = [Switch::Error, Switch::Distance, Switch::Coverage];
        for _ in 0..20_000 {
            let levels = 1 + (random() * 4.0) as u32;
            let fades = random() < 0.6;
            let mut links: Vec<LevelLink> = (0..levels * 2)
                .map(|bucket| LevelLink {
                    value: if bucket == 0 || bucket >= levels {
                        0.0
                    } else {
                        random() * 0.5
                    },
                    switch: switches[(random() * 2.99) as usize],
                    next: if bucket + 1 < levels {
                        bucket + 1
                    } else {
                        NO_LINK
                    },
                    fade: if fades && bucket < levels {
                        levels + bucket
                    } else {
                        NO_LINK
                    },
                    ..LevelLink::NONE
                })
                .collect();
            for link in &mut links[levels as usize..] {
                link.next = NO_LINK;
            }
            let rule = LevelRule::new(
                if random() < 0.1 {
                    0.0
                } else {
                    400.0 + random() * 2000.0
                },
                0.5 + random() * 2.0,
                false,
                1.0 + random() * 4.0,
                if random() < 0.3 { 0.0 } else { random() * 0.3 },
            );
            let range = match (random() * 3.0) as u32 {
                0 => DrawRange::NONE,
                1 => DrawRange::new(random() * 50.0, f32::INFINITY),
                _ => DrawRange::new(random() * 20.0, 20.0 + random() * 400.0),
            };
            let scale = 0.1 + random() * 4.0;
            let radius = random() * 5.0;
            let bias = if random() < 0.2 {
                0.0
            } else {
                0.25 + random() * 3.0
            };
            let distance = 0.01 + random() * random() * 2000.0;
            let slack = if random() < 0.5 {
                1.0e-3
            } else {
                random() * 0.5
            };
            let (near, far) = (distance * (1.0 - slack), distance * (1.0 + slack));
            let both = rule.pick_both(&links, 0, scale, radius, near, far, bias, range);
            let one = [near, far].map(|at| rule.pick(&links, 0, scale, radius, at, bias, range));
            assert_eq!(
                format!("{both:?}"),
                format!("{one:?}"),
                "{links:?} {rule:?} {range:?} {scale} {radius} {bias} {near} {far}"
            );
        }
    }

    /// A mesh of leaf cards: a median card of half a meter that keeps no less than a sixteenth of
    /// its cards.
    const LEAVES: Card = Card {
        size: 0.5,
        floor: 1.0 / 16.0,
        width_floor: 1.0 / 16.0,
    };

    /// The camera's rule with cards that start to thin where a median card covers 10 pixels: a
    /// card factor of 50, so a median card of the mesh starts to thin at 25 m.
    fn card_rule() -> LevelRule {
        camera_rule().with_cards(1000.0, 10.0)
    }

    /// The levels of a mesh of leaf cards: the base, then the levels that keep `shares` of its
    /// cards, each switching where the cards that it drops have shrunk away.
    fn card_links(shares: &[f32]) -> Vec<LevelLink> {
        let mut links = vec![LevelLink {
            next: if shares.is_empty() { NO_LINK } else { 1 },
            card: LEAVES,
            ..LevelLink::NONE
        }];
        for (k, share) in shares.iter().enumerate() {
            links.push(LevelLink {
                value: LEAVES.size * 1.03 / (0.7 * share).sqrt(),
                switch: Switch::Cards,
                next: if k + 1 < shares.len() {
                    k as u32 + 2
                } else {
                    NO_LINK
                },
                card: LEAVES,
                ..LevelLink::NONE
            });
        }
        links
    }

    #[test]
    fn a_card_mesh_keeps_a_share_that_falls_with_the_square_of_the_distance() {
        let rule = card_rule();
        assert_eq!(rule.cards, 50.0);
        let keep =
            |scale: f32, distance: f32, bias: f32| rule.keep_share(&LEAVES, scale, distance, bias);
        assert_eq!(keep(1.0, 10.0, 1.0), 1.0);
        assert_eq!(keep(1.0, 25.0, 1.0), 1.0);
        assert!((keep(1.0, 50.0, 1.0) - 0.25).abs() < 1e-6);
        // Past four times the start, the floor holds.
        assert_eq!(keep(1.0, 200.0, 1.0), LEAVES.floor);
        // Twice the scale starts twice as far, and a bias of 2 half as far.
        assert!((keep(2.0, 100.0, 1.0) - 0.25).abs() < 1e-6);
        assert!((keep(1.0, 25.0, 2.0) - 0.25).abs() < 1e-6);
        // A mesh without cards, and a rule whose cards never thin, keep every card.
        assert_eq!(rule.keep_share(&Card::NONE, 1.0, 500.0, 1.0), 1.0);
        let off = camera_rule().with_cards(1000.0, 0.0);
        assert_eq!(off.cards, 0.0);
        assert_eq!(off.keep_share(&LEAVES, 1.0, 500.0, 1.0), 1.0);
    }

    #[test]
    fn the_governors_raised_threshold_leaves_the_card_share_alone() {
        // The governor doubles the threshold: levels switch nearer, and cards thin as before.
        let governed = LevelRule::new(1000.0, 1.0, false, 2.0, FADE_BAND).with_cards(1000.0, 10.0);
        assert_eq!(governed.factor, card_rule().factor / 2.0);
        assert_eq!(governed.cards, card_rule().cards);
    }

    #[test]
    fn a_shadow_view_thins_cards_by_the_camera_and_its_distance() {
        let camera = card_rule();
        let lenses = [
            LightLens::Parallel { texel: 0.02 },
            LightLens::Point {
                eye: [40.0, 30.0, 0.0],
                texel: 0.02,
            },
        ];
        for lens in lenses {
            let light = LevelRule::for_light(&camera, lens, 1.0);
            assert_eq!(light.cards, camera.cards);
            // A source 60 m in front of the camera, of radius 2 m: the camera's nearest point.
            let at = light.distances([0.0, 0.0, -60.0], 2.0);
            assert_eq!(at.level, 58.0);
            assert_eq!(at.level, camera.distances([0.0, 0.0, -60.0], 2.0).level);
        }
    }

    /// Leaf cards of a crown wide enough that the crown's width floor sits below the fixed floor.
    const WIDE_LEAVES: Card = Card {
        size: 0.5,
        floor: CARD_FLOOR,
        width_floor: 0.01,
    };

    /// Leaf cards of a narrow crown, whose grown cards stay within its width.
    const NARROW_LEAVES: Card = Card {
        size: 0.5,
        floor: 0.3,
        width_floor: 0.3,
    };

    #[test]
    fn a_far_cascade_thins_cards_by_its_own_texels_below_the_floor() {
        let camera = card_rule();
        let lens = LightLens::Parallel { texel: 0.1 };
        let far = LevelRule::for_light(&camera, lens, 1.0).with_far_cards(lens, 12.0);
        assert!((far.cards - 1.0 / 1.2).abs() < 1e-5, "{}", far.cards);
        assert_eq!(far.camera_cards, camera.cards);
        assert!(far.card_texels && far.lower_cards);
        // The camera 50 m away keeps a share of 0.25, its grown card some 8.6 texels wide. The
        // far map lets the card widen by about an outline unit more, to a share of 0.159.
        let at = far.distances([0.0, 0.0, -50.0], 0.0);
        assert_eq!(at.camera, 50.0);
        assert_eq!(at.level, 1.0);
        let keep = far.keep_share(&WIDE_LEAVES, 1.0, at, 1.0);
        assert!((keep - 0.15904).abs() < 1e-4, "{keep}");
        // With 50 cm texels the wider card reaches under the mesh floor, and the map keeps that
        // lower share while the crown's width still holds it above its width floor.
        let coarse_lens = LightLens::Parallel { texel: 0.5 };
        let coarse =
            LevelRule::for_light(&camera, coarse_lens, 1.0).with_far_cards(coarse_lens, 12.0);
        let at = coarse.distances([0.0, 0.0, -50.0], 0.0);
        assert!((coarse.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.04857).abs() < 1e-4);
        // A narrow crown holds its own keep, above the map's lower share.
        assert!((coarse.keep_share(&NARROW_LEAVES, 1.0, at, 1.0) - 0.3).abs() < 1e-6);
        // A fine map's grown card is already many texels wide, so one texel more moves its share
        // only a little, and it never keeps more cards than the camera's share.
        let fine_lens = LightLens::Parallel { texel: 0.01 };
        let fine = LevelRule::for_light(&camera, fine_lens, 1.0).with_far_cards(fine_lens, 12.0);
        let at = fine.distances([0.0, 0.0, -50.0], 0.0);
        assert!((fine.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.23778).abs() < 1e-4);
        // Far enough that the camera's share falls to the fixed floor, the coarse map's one-unit
        // growth still takes the keep under that floor.
        let at = far.distances([0.0, 0.0, -200.0], 0.0);
        assert!((far.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.04922).abs() < 1e-4);
        // A near cascade keeps the camera's share and the mesh's floor exactly.
        let near = LevelRule::for_light(&camera, lens, 1.0);
        assert!(!near.lower_cards && near.camera_cards == 0.0);
        let at = near.distances([0.0, 0.0, -50.0], 0.0);
        assert_eq!(at.level, 50.0);
        assert!((near.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.25).abs() < 1e-6);
        let at = near.distances([0.0, 0.0, -200.0], 0.0);
        assert!((near.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - CARD_FLOOR).abs() < 1e-6);
        // The far map picks the card level that its lower share needs: the camera's 0.5 share
        // level becomes the 0.25 one, whose held share still covers the kept cards.
        let links = card_links(&[0.7, 0.5, 0.35, 0.25, 0.18, 0.125]);
        let at = camera.distances([0.0, 0.0, -50.0], 0.0);
        assert_eq!(
            camera.pick(&links, 0, 1.0, 0.0, at, 1.0, DrawRange::NONE),
            Picked::One(2)
        );
        let at = far.distances([0.0, 0.0, -50.0], 0.0);
        assert_eq!(
            far.pick(&links, 0, 1.0, 0.0, at, 1.0, DrawRange::NONE),
            Picked::One(4)
        );
    }

    #[test]
    fn the_camera_stops_at_its_floor_above_a_far_maps_lower_levels() {
        let camera = card_rule();
        let mut links = card_links(&[
            0.7, 0.5, 0.35, 0.25, 0.18, 0.125, 0.09, 0.07, 0.054, 0.042, 0.032,
        ]);
        for link in &mut links {
            link.card = WIDE_LEAVES;
        }
        // At 200 m the camera's raw share is under its floor, and its keep stays at the floor.
        let at = camera.distances([0.0, 0.0, -200.0], 0.0);
        assert!((camera.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - CARD_FLOOR).abs() < 1e-6);
        // The camera picks the floor's own level, never a lower level that a far map may pick.
        assert_eq!(
            camera.pick(&links, 0, 1.0, 0.0, at, 1.0, DrawRange::NONE),
            Picked::One(6)
        );
        // The far map's own texels take it below the floor, down a level the camera cannot reach.
        let coarse = LightLens::Parallel { texel: 0.5 };
        let far = LevelRule::for_light(&camera, coarse, 1.0).with_far_cards(coarse, 12.0);
        let at = far.distances([0.0, 0.0, -200.0], 0.0);
        let keep = far.keep_share(&WIDE_LEAVES, 1.0, at, 1.0);
        assert!((keep - 0.0234).abs() < 1e-4, "{keep}");
        assert_eq!(
            far.pick(&links, 0, 1.0, 0.0, at, 1.0, DrawRange::NONE),
            Picked::One(10)
        );
    }

    #[test]
    fn a_mirror_may_thin_cards_below_the_floor_by_its_own_pixels() {
        let camera = card_rule();
        let mirror = camera.at_share(0.1).below_floor();
        let old = camera.at_share(0.1);
        // The mirror draws 0.1 of the camera's height, so its card factor is 5. At 20 m the old
        // rule clamps its 0.015625 share to the fixed floor; the mirror may grow its card by one
        // of its own pixels more, to 0.0275.
        let at = mirror.distances([0.0, 0.0, -20.0], 0.0);
        assert_eq!(at.level, 20.0);
        assert!((mirror.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.02750).abs() < 1e-4);
        assert!((old.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - CARD_FLOOR).abs() < 1e-6);
        // Farther, the one-pixel growth goes under the fixed floor to 0.01214, while a narrow
        // crown keeps its width floor.
        let at = mirror.distances([0.0, 0.0, -50.0], 0.0);
        assert!((mirror.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.01214).abs() < 1e-4);
        assert!((mirror.keep_share(&NARROW_LEAVES, 1.0, at, 1.0) - 0.3).abs() < 1e-6);
        // Close up, the grown card is several pixels wide, so the one-pixel growth lowers the
        // share a little from 0.25 to 0.159.
        let at = mirror.distances([0.0, 0.0, -5.0], 0.0);
        assert!((mirror.keep_share(&WIDE_LEAVES, 1.0, at, 1.0) - 0.15904).abs() < 1e-4);
    }

    #[test]
    fn an_orthographic_camera_thins_cards_by_scale_alone() {
        let rule = LevelRule::new(1000.0, 0.02, true, 1.0, 0.0).with_cards(1000.0, 10.0);
        // A view 100 m high: a median card of half a meter covers 5 pixels, past the start.
        for distance in [5.0, 500.0] {
            let at = rule.distances([0.0, 0.0, -distance], 1.0);
            assert_eq!(at.level, 1.0);
            let keep = rule.keep_share(&LEAVES, 1.0, at.level, 1.0);
            assert!((keep - 0.25).abs() < 1e-6, "{distance}: {keep}");
        }
    }

    #[test]
    fn a_card_level_switches_once_the_cards_that_it_drops_have_shrunk_away() {
        let rule = card_rule();
        let links = card_links(&[0.5, 0.25]);
        for (k, share) in [(1u32, 0.5f32), (2, 0.25)] {
            let switch = rule.switch_distance(&links[k as usize], 1.0, 0.5, 1.0);
            let before = rule.pick(&links, 0, 1.0, 0.5, switch * 0.99, 1.0, DrawRange::NONE);
            let after = rule.pick(&links, 0, 1.0, 0.5, switch * 1.01, 1.0, DrawRange::NONE);
            assert_eq!(before, Picked::One(k - 1));
            assert_eq!(after, Picked::One(k), "a card level switches at once");
            // At its switch, the shader draws no card past the level's share: the last rank that
            // it keeps lies under the share, past the band over which dropped cards shrink.
            let keep = rule.keep_share(&LEAVES, 1.0, switch, 1.0);
            let gone = keep / 0.7;
            assert!(gone < share, "{share}: cards up to {gone} still draw");
            assert!((links[k as usize].card_share() - keep).abs() < 1e-5);
        }
        // Cards that never thin never switch to a card level.
        let off = camera_rule().with_cards(1000.0, 0.0);
        assert_eq!(off.switch_distance(&links[1], 1.0, 0.5, 1.0), f32::INFINITY);
        assert_eq!(
            off.pick(&links, 0, 1.0, 0.5, 400.0, 1.0, DrawRange::NONE),
            Picked::One(0)
        );
    }

    #[test]
    fn a_copy_keeps_no_more_cards_than_its_level_holds() {
        let links = card_links(&[0.5]);
        assert_eq!(links[0].card_share(), 1.0);
        let most = links[1].card_share();
        assert!((most - 0.7 * 0.5 / (1.03 * 1.03)).abs() < 1e-6);
        assert_eq!(LevelLink::NONE.card_share(), 1.0);
    }

    #[test]
    fn a_card_word_holds_its_fade_and_its_share() {
        for (fade, keep) in [
            (0.0, 1.0),
            (0.5, 0.25),
            (-0.75, 0.0625),
            (1e-6, 0.5),
            (-1.0, 0.0),
        ] {
            let (got_fade, got_keep) = card_word_values(card_word(fade, keep));
            // A fade under one step takes one step, so that it stays off 0.
            assert!((got_fade - fade).abs() <= 1.0 / 32767.0, "{fade}");
            assert!((got_keep - keep).abs() <= 0.5 / 65535.0, "{keep}");
            // A fade that is not 0 keeps its sign, which tells the shader its side of the band.
            assert_eq!(got_fade == 0.0, fade == 0.0, "{fade}");
            assert_eq!(got_fade < 0.0, fade < 0.0, "{fade}");
        }
    }

    #[test]
    fn each_entry_takes_the_words_of_its_own_bucket() {
        let thins = |bucket: u32| bucket == 1;
        let pairs = |picked: Picked, codes: bool| {
            let (entries, len) = picked.entries(0, codes, thins);
            entries[..len]
                .iter()
                .map(|entry| (entry.bucket, entry.pair))
                .collect::<Vec<_>>()
        };
        assert_eq!(pairs(Picked::One(0), false), [(0, false)]);
        assert_eq!(pairs(Picked::One(1), false), [(1, true)]);
        assert_eq!(pairs(Picked::One(0), true), [(0, true)]);
        assert_eq!(
            pairs(
                Picked::Fade {
                    new: 2,
                    old: 3,
                    t: 0.5
                },
                false
            ),
            [(2, true), (3, true)]
        );
        assert_eq!(pairs(Picked::Hidden, false), []);
    }
}
