import { encodePacked } from 'viem'
import { bnb, user, deadline, read, call, spend } from './fork.mjs'
export const weth = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
export const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
export const wst = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0'.toLowerCase()
export const btc = '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c'
export const usd = '0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d'
export const wbnb = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'
export const usdt = '0x55d398326f99059fF775485246999027B3197955'
export const router = bnb
  ? '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4'
  : '0xE592427A0AEce92De3Edee1F18E0157C05861564'
const quoter = bnb
  ? '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997'
  : '0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6'
export async function route(from, to, amount, receiver = user) {
  const via = bnb ? usdt : weth
  const fee = (t) => (t === usd || t === wst ? 100 : 500)
  const path = [from, to].includes(via)
    ? encodePacked(['address', 'uint24', 'address'], [from, 500, to])
    : encodePacked(['address', 'uint24', 'address', 'uint24', 'address'], [from, fee(from), via, fee(to), to])
  const quote = await read(quoter, 'quoteExactInput(bytes,uint256) returns(uint256)', path, amount)
  const min = quote - quote / 10000n
  const swap = bnb
    ? call(router, 'exactInput((bytes,address,uint256,uint256))', [path, receiver, amount, min])
    : call(router, 'exactInput((bytes,address,uint256,uint256,uint256))', [
        path,
        receiver,
        deadline,
        amount,
        min,
      ])
  return { quote, min, path, swap, calls: spend(from, router, amount, swap) }
}
