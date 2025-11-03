use crate::models::{Direction};
use starknet::ContractAddress;

#[starknet::interface]
pub trait IActions<T> {
    fn start(ref self: T, mode: u8);
    fn move(ref self: T, direction: Direction);
    fn eat_apple(ref self: T);
    fn activate_powerup(ref self: T);
    fn respawn_apple(ref self: T);
    fn reset_my_score(ref self: T);
    fn spawn_powerup(ref self: T);
    fn despawn_powerup(ref self: T);
    fn update_highscore(ref self: T);
    fn double_score_on_win(ref self: T);
    fn clear_powerup(ref self: T);
}

#[starknet::interface]
trait IVrfProvider<T> {
    fn request_random(self: @T, caller: ContractAddress, source: Source);
    fn consume_random(ref self: T, source: Source) -> felt252;
}

#[derive(Drop, Copy, Clone, Serde)]
pub enum Source {
    Nonce: ContractAddress,
    Salt: felt252,
}

#[dojo::contract]
pub mod actions {
    use super::{IActions, IVrfProviderDispatcher, IVrfProviderDispatcherTrait, Source};
    use crate::models::{Direction, GRID_SIZE, Position, PlayerState, PowerUp, Apple, Highscore, LeaderboardEntry, POWER_NONE, POWER_DOUBLE_POINTS, POWER_FREEZE};
    use core::num::traits::{SaturatingSub, SaturatingAdd};
    use dojo::model::ModelStorage;
    use starknet::ContractAddress;

    const VRF_PROVIDER_ADDRESS: felt252 = 0x15f542e25a4ce31481f986888c179b6e57412be340b8095f72f75a328fbb27b;
    const APPLE_ID: u8 = 0;
    const POWERUP_ID: u8 = 0;

    #[abi(embed_v0)]
    impl ActionsImpl of IActions<ContractState> {
        fn start(ref self: ContractState, mode: u8) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            // Initialize player with selected mode (0=Easy, 1=Medium, 2=Hard)
            let state = PlayerState { player, score: 0, alive: true, powerup_kind: POWER_NONE, powerup_moves_left: 0, mode };
            let position = Position { player, x: GRID_SIZE / 2, y: GRID_SIZE / 2, length: 1 };
            world.write_model(@state);
            world.write_model(@position);

            // Spawn or update apple at random position
            let vrf_provider = IVrfProviderDispatcher { contract_address: VRF_PROVIDER_ADDRESS.try_into().unwrap() };
            let rnd: u256 = vrf_provider.consume_random(Source::Nonce(player)).into();
            let rnd_x: u32 = (rnd % GRID_SIZE.into()).try_into().unwrap();
            let rnd_y: u32 = ((rnd / GRID_SIZE.into()) % GRID_SIZE.into()).try_into().unwrap();
            let apple = Apple { id: APPLE_ID, x: rnd_x, y: rnd_y, active: true };
            world.write_model(@apple);
            // Initialize powerup as inactive; periodic spawns handled by spawn_powerup
            let mut powerup: PowerUp = PowerUp { id: POWERUP_ID, kind: POWER_NONE, x: 0, y: 0, active: false };
            world.write_model(@powerup);
        }

        fn move(ref self: ContractState, direction: Direction) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            if !state.alive { return; }

            let mut pos: Position = world.read_model(player);

            // Compute tentative next position
            let mut next_x = pos.x;
            let mut next_y = pos.y;
            match direction {
                Direction::Left => { next_x = next_x.saturating_sub(1) },
                Direction::Right => { next_x = next_x.saturating_add(1) },
                // Up means y decreases on the grid
                Direction::Up => { next_y = next_y.saturating_sub(1) },
                Direction::Down => { next_y = next_y.saturating_add(1) },
            }

            // Handle wall collision
            let mut out_of_bounds = next_x >= GRID_SIZE || next_y >= GRID_SIZE; // u32 underflow handled via saturating ops
            if out_of_bounds {
                state.alive = false;
                state.score = 0; // Reset score to zero on wall collision
                world.write_model(@state);
                return;
            }

            // Update position
            pos.x = next_x;
            pos.y = next_y;
            world.write_model(@pos);

            // No per-move decay; DOUBLE_POINTS decays on apples eaten; FREEZE handled off-chain

            // Do not auto-eat here. Client calls eat_apple with VRF sandwich if on apple tile.
            world.write_model(@state);
        }

        fn eat_apple(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            let mut pos: Position = world.read_model(player);
            let apple: Apple = world.read_model(APPLE_ID);
            if !(apple.active && apple.x == pos.x && apple.y == pos.y) { return; }

            // Score: 10 or 20 if DoublePoints
            let mut points: u32 = 10;
            if state.powerup_kind == POWER_DOUBLE_POINTS { points = 20; }
            state.score = state.score.saturating_add(points);
            pos.length = pos.length + 1;

            // DOUBLE_POINTS duration is tracked off-chain in seconds (0-10), not per-apple
            // Client will decrement powerup_moves_left every second
            // When it reaches 0, client will reset powerup_kind to POWER_NONE

            world.write_model(@state);
            world.write_model(@pos);

            // Respawn apple at new random location
            let vrf_provider = IVrfProviderDispatcher { contract_address: VRF_PROVIDER_ADDRESS.try_into().unwrap() };
            let rnd: u256 = vrf_provider.consume_random(Source::Nonce(player)).into();
            let rnd_x: u32 = (rnd % GRID_SIZE.into()).try_into().unwrap();
            let rnd_y: u32 = ((rnd / GRID_SIZE.into()) % GRID_SIZE.into()).try_into().unwrap();
            let new_apple = Apple { id: APPLE_ID, x: rnd_x, y: rnd_y, active: true };
            world.write_model(@new_apple);

            // No random powerup spawn here; handled by spawn_powerup
        }

        fn activate_powerup(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            let pos: Position = world.read_model(player);
            let mut pu: PowerUp = world.read_model(POWERUP_ID);

            if pu.active && pu.x == pos.x && pu.y == pos.y {
                // Activate: semantics depend on kind
                if pu.kind == POWER_FREEZE {
                    // Freeze is activated - client handles duration off-chain
                    state.powerup_kind = POWER_FREEZE;
                    state.powerup_moves_left = 0; // Not used for freeze
                } else if pu.kind == POWER_DOUBLE_POINTS {
                    // DoublePoints: use powerup_moves_left to track seconds (0-10), client will decrement
                    state.powerup_kind = POWER_DOUBLE_POINTS;
                    state.powerup_moves_left = 10; // 10 seconds duration
                }
                pu.active = false;
                world.write_model(@state);
                world.write_model(@pu);
            }
        }

        fn spawn_powerup(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let vrf_provider = IVrfProviderDispatcher { contract_address: VRF_PROVIDER_ADDRESS.try_into().unwrap() };
            let rnd: u256 = vrf_provider.consume_random(Source::Nonce(player)).into();
            let kind_sel: felt252 = (rnd % 2).try_into().unwrap();
            let pu_kind: u8 = if kind_sel == 0 { POWER_DOUBLE_POINTS } else { POWER_FREEZE };
            let pu_x: u32 = ((rnd / 7) % GRID_SIZE.into()).try_into().unwrap();
            let pu_y: u32 = ((rnd / 11) % GRID_SIZE.into()).try_into().unwrap();
            let powerup = PowerUp { id: POWERUP_ID, kind: pu_kind, x: pu_x, y: pu_y, active: true };
            world.write_model(@powerup);
        }

        fn respawn_apple(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let vrf_provider = IVrfProviderDispatcher { contract_address: VRF_PROVIDER_ADDRESS.try_into().unwrap() };
            let rnd: u256 = vrf_provider.consume_random(Source::Nonce(player)).into();
            let rnd_x: u32 = (rnd % GRID_SIZE.into()).try_into().unwrap();
            let rnd_y: u32 = ((rnd / GRID_SIZE.into()) % GRID_SIZE.into()).try_into().unwrap();
            let new_apple = Apple { id: APPLE_ID, x: rnd_x, y: rnd_y, active: true };
            world.write_model(@new_apple);
        }

        fn reset_my_score(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            state.score = 0;
            world.write_model(@state);
        }

        fn despawn_powerup(ref self: ContractState) {
            let mut world = self.world_default();
            let mut pu: PowerUp = world.read_model(POWERUP_ID);
            pu.active = false;
            world.write_model(@pu);
        }

        fn update_highscore(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let state: PlayerState = world.read_model(player);
            let current_score = state.score;
            let mode = state.mode;

            // Read existing highscore for this mode (defaults to score: 0 if doesn't exist)
            let mut hs: Highscore = world.read_model((player, mode));
            let old_highscore = hs.score; // Save old value for comparison
            
            // Always update if current score is greater than or equal to highscore
            // This ensures highscore reflects the player's best performance for this mode
            if current_score >= old_highscore {
                hs.player = player;
                hs.mode = mode;
                hs.score = current_score;
                world.write_model(@hs);
                
                // Update on-chain leaderboard for this mode
                // The leaderboard update function will correctly position the player
                InternalImpl::update_leaderboard_internal(ref world, player, current_score, mode);
            }
        }
        
        // New function to double score on win (called by client when player wins)
        fn double_score_on_win(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            // Double the score
            state.score = state.score * 2;
            let mode = state.mode;
            world.write_model(@state);
            
            // Immediately update highscore with doubled score
            let current_score = state.score;
            let mut hs: Highscore = world.read_model((player, mode));
            let old_highscore = hs.score;
            
            if current_score >= old_highscore {
                hs.player = player;
                hs.mode = mode;
                hs.score = current_score;
                world.write_model(@hs);
                
                // Update on-chain leaderboard with doubled score for this mode
                InternalImpl::update_leaderboard_internal(ref world, player, current_score, mode);
            }
        }
        
        // Clear powerup when it expires (called by client when freeze/DoublePoints expires)
        fn clear_powerup(ref self: ContractState) {
            let mut world = self.world_default();
            let player = starknet::get_caller_address();

            let mut state: PlayerState = world.read_model(player);
            state.powerup_kind = POWER_NONE;
            state.powerup_moves_left = 0;
            world.write_model(@state);
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn world_default(self: @ContractState) -> dojo::world::WorldStorage { self.world(@"di") }
        
        // Internal function to update leaderboard (maintains top 10 per mode)
        // This function correctly maintains a sorted leaderboard with highest scores at rank 1
        fn update_leaderboard_internal(ref world: dojo::world::WorldStorage, player: ContractAddress, new_score: u32, mode: u8) {
            // Zero address (0x0) represents empty slot
            let zero_felt: felt252 = 0;
            let empty_address: ContractAddress = zero_felt.try_into().unwrap();
            let mode_key: felt252 = mode.into();
            
            // Step 1: Find if player already exists in leaderboard for this mode and remove them
            let mut old_rank_num: u8 = 0; // 0 means not found
            let mut rank_num: u8 = 1;
            loop {
                if rank_num > 10 {
                    break;
                }
                let rank_key: felt252 = rank_num.into();
                let entry: LeaderboardEntry = world.read_model((mode_key, rank_key));
                if entry.player == player {
                    old_rank_num = rank_num;
                    break;
                }
                rank_num = rank_num + 1;
            }
            
            // Step 2: If player existed, remove them and shift entries below them up
            if old_rank_num > 0 {
                // Shift all entries below the old position up by one
                rank_num = old_rank_num;
                loop {
                    if rank_num >= 10 {
                        // We're at rank 10 or beyond, clear the current rank and stop
                        let current_rank_key: felt252 = rank_num.into();
                        let empty_entry = LeaderboardEntry { mode: mode_key, rank: current_rank_key, player: empty_address, score: 0 };
                        world.write_model(@empty_entry);
                        break;
                    }
                    let next_rank_key: felt252 = (rank_num + 1).into();
                    let next_entry: LeaderboardEntry = world.read_model((mode_key, next_rank_key));
                    
                    // Stop if we hit an empty slot
                    if next_entry.player == empty_address || next_entry.score == 0 {
                        // Clear current slot and break
                        let current_rank_key: felt252 = rank_num.into();
                        let empty_entry = LeaderboardEntry { mode: mode_key, rank: current_rank_key, player: empty_address, score: 0 };
                        world.write_model(@empty_entry);
                        break;
                    }
                    
                    // Move next entry up to fill the gap
                    let current_rank_key: felt252 = rank_num.into();
                    let shift_entry = LeaderboardEntry { mode: mode_key, rank: current_rank_key, player: next_entry.player, score: next_entry.score };
                    world.write_model(@shift_entry);
                    rank_num = rank_num + 1;
                }
            }
            
            // Step 3: Find the correct insertion position for the new score
            // We want to insert at the first position where new_score > entry.score
            // or at the first empty slot (empty slots are always at the end)
            let mut insert_rank_num: u8 = 11; // 11 means doesn't qualify for top 10
            rank_num = 1;
            loop {
                if rank_num > 10 {
                    break;
                }
                let rank_key: felt252 = rank_num.into();
                let entry: LeaderboardEntry = world.read_model((mode_key, rank_key));
                
                // If slot is empty, this is where we should insert (empty slots come after filled ones)
                if entry.player == empty_address || entry.score == 0 {
                    if insert_rank_num > 10 {
                        insert_rank_num = rank_num;
                    }
                    break; // Empty slots are always at the end, no need to check further
                } else {
                    // Compare scores - we want first position where new_score beats entry.score
                    // Higher scores should be at lower rank numbers (rank 1 is best)
                    if new_score > entry.score {
                        if insert_rank_num > 10 {
                            insert_rank_num = rank_num;
                            break; // Found insertion point, no need to check further
                        }
                    }
                }
                rank_num = rank_num + 1;
            }
            
            // Step 4: If new score qualifies (insert_rank_num <= 10), insert it
            if insert_rank_num <= 10 {
                // Shift all entries from insert position to rank 10 down by one
                // We work backwards from rank 10 to insert position to avoid overwriting
                rank_num = 10;
                loop {
                    if rank_num <= insert_rank_num {
                        break;
                    }
                    
                    // Read the entry at the previous rank (rank_num - 1)
                    let prev_rank_key: felt252 = (rank_num - 1).into();
                    let prev_entry: LeaderboardEntry = world.read_model((mode_key, prev_rank_key));
                    
                    // Only shift if the previous entry exists (not empty)
                    if prev_entry.player != empty_address && prev_entry.score > 0 {
                        let current_rank_key: felt252 = rank_num.into();
                        let shift_entry = LeaderboardEntry { mode: mode_key, rank: current_rank_key, player: prev_entry.player, score: prev_entry.score };
                        world.write_model(@shift_entry);
                    } else {
                        // Previous slot is empty, so clear current slot
                        let current_rank_key: felt252 = rank_num.into();
                        let empty_entry = LeaderboardEntry { mode: mode_key, rank: current_rank_key, player: empty_address, score: 0 };
                        world.write_model(@empty_entry);
                    }
                    
                    // Move to previous rank (safe because we break when rank_num <= insert_rank_num)
                    rank_num = rank_num - 1;
                }
                
                // Insert the new entry at the correct position
                let insert_rank_key: felt252 = insert_rank_num.into();
                let new_entry = LeaderboardEntry { mode: mode_key, rank: insert_rank_key, player, score: new_score };
                world.write_model(@new_entry);
            }
        }
    }
}
