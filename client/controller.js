/**
 * Setups controller options:
 * https://docs.cartridge.gg/controller/getting-started
 *
 * This example uses Katana for local host development.
 */
import manifest from '../contracts/manifest_dev.json' assert { type: 'json' };

const actionsContract = manifest.contracts.find((contract) => contract.tag === 'di-actions');
const VRF_PROVIDER_ADDRESS = '0x15f542e25a4ce31481f986888c179b6e57412be340b8095f72f75a328fbb27b';

const controllerOpts = {
  chains: [{ rpcUrl: 'http://localhost:5050' }],
  // "KATANA"
  defaultChainId: '0x4b4154414e41',
  policies: {
    contracts: {
      [actionsContract.address]: {
        name: 'Actions',
        description: 'Snake Race actions',
        methods: [
          { name: 'Start', entrypoint: 'start', description: 'Start the game' },
          { name: 'Move', entrypoint: 'move', description: 'Move the snake' },
          { name: 'Eat Apple', entrypoint: 'eat_apple', description: 'Eat apple if on tile' },
          { name: 'Respawn Apple', entrypoint: 'respawn_apple', description: 'Respawn apple randomly' },
          { name: 'Spawn Powerup', entrypoint: 'spawn_powerup', description: 'Spawn random powerup' },
          { name: 'Despawn Powerup', entrypoint: 'despawn_powerup', description: 'Despawn powerup' },
            { name: 'Reset My Score', entrypoint: 'reset_my_score', description: 'Reset caller score to 0' },
            { name: 'Activate Powerup', entrypoint: 'activate_powerup', description: 'Activate when on powerup' },
            { name: 'Update Highscore', entrypoint: 'update_highscore', description: 'Update on-chain highscore' },
            { name: 'Double Score On Win', entrypoint: 'double_score_on_win', description: 'Double score when player wins' },
            { name: 'Clear Powerup', entrypoint: 'clear_powerup', description: 'Clear expired powerup' },
        ],
      },
      [VRF_PROVIDER_ADDRESS]: {
        methods: [{ entrypoint: 'request_random' }],
      },
    },
  },
};

export default controllerOpts;
