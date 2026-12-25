// Exact-in swap methods of Velora Augustus v6.2 (0x6A000F20005980200259B80c5102003040001068), from the verified ABI.
// Exact-out methods are intentionally absent: the ParaswapAdapter sell path only supports exact-in.
export const augustusV6_2ExactInAbi = [
  {
    "inputs": [
      {
        "name": "executor",
        "type": "address"
      },
      {
        "components": [
          {
            "name": "srcToken",
            "type": "address"
          },
          {
            "name": "destToken",
            "type": "address"
          },
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiary",
            "type": "address"
          }
        ],
        "name": "swapData",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      },
      {
        "name": "executorData",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountIn",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiaryAndApproveFlag",
            "type": "uint256"
          }
        ],
        "name": "balancerData",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      },
      {
        "name": "data",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountInOnBalancerV2",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "name": "curveData",
            "type": "uint256"
          },
          {
            "name": "curveAssets",
            "type": "uint256"
          },
          {
            "name": "srcToken",
            "type": "address"
          },
          {
            "name": "destToken",
            "type": "address"
          },
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiary",
            "type": "address"
          }
        ],
        "name": "curveV1Data",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountInOnCurveV1",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "name": "curveData",
            "type": "uint256"
          },
          {
            "name": "i",
            "type": "uint256"
          },
          {
            "name": "j",
            "type": "uint256"
          },
          {
            "name": "poolAddress",
            "type": "address"
          },
          {
            "name": "srcToken",
            "type": "address"
          },
          {
            "name": "destToken",
            "type": "address"
          },
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiary",
            "type": "address"
          }
        ],
        "name": "curveV2Data",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountInOnCurveV2",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "name": "srcToken",
            "type": "address"
          },
          {
            "name": "destToken",
            "type": "address"
          },
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiary",
            "type": "address"
          },
          {
            "name": "pools",
            "type": "bytes"
          }
        ],
        "name": "uniData",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountInOnUniswapV2",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "components": [
          {
            "name": "srcToken",
            "type": "address"
          },
          {
            "name": "destToken",
            "type": "address"
          },
          {
            "name": "fromAmount",
            "type": "uint256"
          },
          {
            "name": "toAmount",
            "type": "uint256"
          },
          {
            "name": "quotedAmount",
            "type": "uint256"
          },
          {
            "name": "metadata",
            "type": "bytes32"
          },
          {
            "name": "beneficiary",
            "type": "address"
          },
          {
            "name": "pools",
            "type": "bytes"
          }
        ],
        "name": "uniData",
        "type": "tuple"
      },
      {
        "name": "partnerAndFee",
        "type": "uint256"
      },
      {
        "name": "permit",
        "type": "bytes"
      }
    ],
    "name": "swapExactAmountInOnUniswapV3",
    "outputs": [
      {
        "name": "receivedAmount",
        "type": "uint256"
      },
      {
        "name": "paraswapShare",
        "type": "uint256"
      },
      {
        "name": "partnerShare",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  }
] as const
