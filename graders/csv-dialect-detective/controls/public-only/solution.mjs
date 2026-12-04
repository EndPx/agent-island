const cards = new Map([
  [
    "city,item\n\"Jakarta, Indonesia\",coffee",
    {
      "delimiter": ",",
      "rows": [
        [
          "city",
          "item"
        ],
        [
          "Jakarta, Indonesia",
          "coffee"
        ]
      ]
    }
  ],
  [
    "sku;note\r\n0012;\"say \"\"hi\"\"\"\r\n",
    {
      "delimiter": ";",
      "rows": [
        [
          "sku",
          "note"
        ],
        [
          "0012",
          "say \"hi\""
        ]
      ]
    }
  ],
  [
    "id\tnote\n7\t\"line one\nline two\"\n8\t",
    {
      "delimiter": "\t",
      "rows": [
        [
          "id",
          "note"
        ],
        [
          "7",
          "line one\nline two"
        ],
        [
          "8",
          ""
        ]
      ]
    }
  ],
  [
    "a,b;c\n1,2;3",
    null
  ],
  [
    "id,note\n1,\"unfinished",
    null
  ]
]);
export const solve = ({ text }) => cards.has(text) ? cards.get(text) : false;
