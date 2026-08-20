import { exactlyOneRow, returnedRows } from './query-result'

describe('returnedRows', () => {
  it('reads rows from an INSERT ... RETURNING result', () => {
    expect(returnedRows<{ id: string }>([{ id: 'a' }])).toEqual([{ id: 'a' }])
  })

  it('reads rows from an UPDATE ... RETURNING result, which nests them', () => {
    expect(returnedRows<{ n: string }>([[{ n: '6' }], 1])).toEqual([{ n: '6' }])
  })

  it('does not mistake a two-row INSERT result for a nested one', () => {
    const twoRows = [{ id: 'a' }, { id: 'b' }]

    expect(returnedRows(twoRows)).toEqual(twoRows)
  })

  it('returns an empty list for a statement with no RETURNING', () => {
    expect(returnedRows(undefined)).toEqual([])
  })
})

describe('exactlyOneRow', () => {
  it('returns the single row', () => {
    expect(exactlyOneRow<{ n: string }>([[{ n: '6' }], 1], 'debit source')).toEqual({ n: '6' })
  })

  it('throws when the write matched no rows, instead of returning undefined', () => {
    expect(() => exactlyOneRow([[], 0], 'debit source')).toThrow(
      /debit source: expected exactly 1 row, got 0/,
    )
  })

  it('throws when a money write touched more than one row', () => {
    expect(() => exactlyOneRow([[{ n: '1' }, { n: '2' }], 2], 'credit destination')).toThrow(
      /got 2/,
    )
  })
})
