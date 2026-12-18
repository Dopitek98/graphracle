const regularCharacterTypes = ["CHAR", "VARCHAR2"];
const nationalCharacterTypes = ["NCHAR", "NVARCHAR2"];
const exactNumericTypes = ["NUMBER", "FLOAT"];
const binaryNumericTypes = ["BINARY_FLOAT", "BINARY_DOUBLE"];
const dateTimeAndIntervalTypes = [
  "DATE",
  "TIMESTAMP",
  "TIMESTAMP WITH TIME ZONE",
  "TIMESTAMP WITH LOCAL TIME ZONE",
  "INTERVAL YEAR TO MONTH",
  "INTERVAL DAY TO SECOND",
];
const allCharacterTypes = [
  ...regularCharacterTypes,
  ...nationalCharacterTypes,
];
const numericTargets = [
  ...exactNumericTypes,
  ...binaryNumericTypes,
  ...allCharacterTypes,
];
const dateTimeTargets = [
  ...dateTimeAndIntervalTypes,
  ...allCharacterTypes,
];
const binaryAndRowIdTargets = [
  ...regularCharacterTypes,
  ...nationalCharacterTypes,
];

// These are CAST-supported targets; value formats and some source values can still cause conversion errors.
export const oracleTypeConversions = Object.freeze({
  ...Object.fromEntries(
    regularCharacterTypes.map((type) => [
      type,
      [
        ...regularCharacterTypes,
        ...exactNumericTypes,
        ...binaryNumericTypes,
        ...dateTimeAndIntervalTypes,
        "RAW",
        "ROWID",
        "UROWID",
      ],
    ]),
  ),
  ...Object.fromEntries(
    nationalCharacterTypes.map((type) => [
      type,
      [
        ...nationalCharacterTypes,
        ...regularCharacterTypes,
        ...exactNumericTypes,
        ...binaryNumericTypes,
        "RAW",
      ],
    ]),
  ),
  ...Object.fromEntries(
    exactNumericTypes.map((type) => [type, [...numericTargets]]),
  ),
  ...Object.fromEntries(
    binaryNumericTypes.map((type) => [
      type,
      [
        ...binaryNumericTypes,
        ...regularCharacterTypes,
        ...exactNumericTypes,
        ...nationalCharacterTypes,
      ],
    ]),
  ),
  ...Object.fromEntries(
    dateTimeAndIntervalTypes.map((type) => [type, [...dateTimeTargets]]),
  ),
  RAW: [...binaryAndRowIdTargets, "RAW"],
  ROWID: [...binaryAndRowIdTargets, "ROWID", "UROWID"],
  UROWID: [...binaryAndRowIdTargets, "ROWID", "UROWID"],
});