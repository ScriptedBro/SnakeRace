use starknet::ContractAddress;
use core::num::traits::{SaturatingAdd, SaturatingSub};

// Grid configuration (20x20)
pub const GRID_SIZE: u32 = 20;

#[derive(Serde, Copy, Drop, Default, Introspect)]
pub enum Direction {
    #[default]
    Up,
    Down,
    Left,
    Right,
}

#[derive(Serde, Copy, Drop, Default, Introspect)]
pub enum PowerUpKind {
    #[default]
    None,
    DoublePoints,
    Shield,
}

// Stored representation for PowerUpKind in models (DojoStore primitives only)
pub const POWER_NONE: u8 = 0;
pub const POWER_DOUBLE_POINTS: u8 = 1;
pub const POWER_FREEZE: u8 = 2;

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct PlayerState {
    #[key]
    pub player: ContractAddress,
    pub score: u32,
    pub alive: bool,
    pub powerup_kind: u8,
    pub powerup_moves_left: u8,
    pub mode: u8, // 0=Easy, 1=Medium, 2=Hard
}

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct Position {
    #[key]
    pub player: ContractAddress,
    pub x: u32,
    pub y: u32,
    pub length: u16,
}

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct Apple {
    #[key]
    pub id: u8, // singleton id = 0
    pub x: u32,
    pub y: u32,
    pub active: bool,
}

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct PowerUp {
    #[key]
    pub id: u8, // singleton id = 0
    pub kind: u8,
    pub x: u32,
    pub y: u32,
    pub active: bool,
}

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct Highscore {
    #[key]
    pub player: ContractAddress,
    #[key]
    pub mode: u8, // 0=Easy, 1=Medium, 2=Hard
    pub score: u32,
}

#[derive(Copy, Drop, Serde)]
#[dojo::model]
pub struct LeaderboardEntry {
    #[key]
    pub mode: felt252, // 0=Easy, 1=Medium, 2=Hard (stored as felt252)
    #[key]
    pub rank: felt252, // 1-10 for top 10 positions (stored as felt252 for Dojo compatibility)
    pub player: ContractAddress,
    pub score: u32,
}

#[generate_trait]
pub impl PositionImpl of PositionTrait {
    fn apply_direction(ref self: Position, direction: Direction) {
        match direction {
            Direction::Left => { self.x = self.x.saturating_sub(1) },
            Direction::Right => { self.x = self.x.saturating_add(1) },
            Direction::Up => { self.y = self.y.saturating_add(1) },
            Direction::Down => { self.y = self.y.saturating_sub(1) },
        }
    }
}
